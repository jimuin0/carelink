# CareLink

> この文書には過去の環境・運用記録を含む。現行の作業対象と許可は会話・本書・RESUME.mdを照合し、依存は package-lock.json、cron は src/lib/cron-jobs.data.json と docs/render-cron-consolidation.md を正とする。

## 作業規則（Codex・Claude Code 共通。AGENTS.md はこのファイルへのリンク）

- 最初に [RESUME.md](RESUME.md)、[HANDOFF_AUDIT.md](HANDOFF_AUDIT.md) を読む。このプロジェクト内のみ。他チャットへの連絡・サブエージェント委任・ChatGPT内蔵スケジュールは禁止。将来の自動再開を約束しない。
- 元データを削除しない。秘密値、Cookie、個人情報をGit/ログへ入れない。本人操作・外部所有者対応・未回収証拠をコード修正完了と混同しない。本番通知/予約/店舗の試験、保留機能への着手、新規課金/公開/権限拡大は明示許可なしに行わない。
- APIは既存withRoute、CSRF、getUserによる認証、最新会員の原子書込権限、監査/安全な例外捕捉を踏襲する。schema-snapshot.jsonで列/表を確認し、service-roleはサーバ信頼文脈限定。公開読取anonを書込に使わない。
- CI課金制限だけで停止せず、ローカルで同等検証を行う。未実行CIを成功扱いしない。coverage branch100%を緩和しない。worktreeのnode_modulesを他checkoutへsymlinkしない。コミット前にsecret検査、配信後は実commit/healthを確認。
- 再開の初回確認は対象・差分・manifest一致・進行中ジョブに限定する。一致時は保存済み検証を使い、資料整理を反復せずRESUMEの未完了へ進む。全体再検査は関連コード/環境の変更や失敗など理由がある場合のみ。
- 会話で指定されたGOAL・終了条件と既存の許可を踏まえ、許可された独立作業が残る間は進捗報告後も続ける。認証や許可の待ちを含め、一部が保留でも依存しない作業は止めない。追加判断は未許可の操作や安全条件が不明な箇所に限る。過去の引継ぎ依頼と現行依頼は対象・時点を区別する。
- 通常作業中はAIへの指示・恒久運用ルールのファイルを独自に変更しない。変更案は対象・内容・理由・影響をまとめ、本人が指定したMD管理専用の場所で対象と内容を確認して依頼した場合に実施する。専用の場所を勝手に作成せず他チャットへ連絡しない。依頼された作業記録は恒久ルールと区別する。

## プロジェクト概要
医療・福祉・美容 施設向けの【予約管理・集客・採用】を統合したマルチテナント SaaS（旧 LP から予約管理プラットフォームへ移行済み）。施設オーナーが予約枠・メニュー・スタッフ・クーポンを管理し、来院者は施設検索・予約・問診・レビューを行う。決済は PAY.JP（2026年11月14日 本人決定で Stripe から移行）、メッセージングは LINE / LIFF、メールは Resend を使う。

- フロント／API＝Next.js（App Router・Route Handler・バージョンは package-lock.json）/ デプロイ＝Cloudflare Workers（2026年11月11日に Vercel から切り替え。本番 `https://carelink-jp.com`・`www.` はアペックスへ 301）。`.github/workflows/deploy-cloudflare.yml` が「main 上で CI（push）が成功した最新のコミット」を自動配信する（判定＝`tools/cloudflare/deploy-target.mjs`。手動実行も同じ判定で、CI 未通過は配信できない。本番より古い版には戻さない）。配信前に Worker の秘密値の名前を `tools/cloudflare/required-worker-secrets.json` と照合し、配信後は本番の version と `/`・`/search`・`/register` の中身を確かめ、だめなら `wrangler rollback` で直前の版へ戻して Slack に通知する。main の CI が赤のときも Slack に通知する。確認に失敗して戻したコミットは artifact `bad-deploy-<sha>` で記録され以後は選ばれない（直して配信し直すときだけ手動実行の `retry_sha` で明示）。手動配信は `npm run deploy:cloudflare` だけを使い、公開設定は GitHub のリポジトリ変数が唯一の置き場（`gh variable list` で読む）。サーバーに秘密値を足したら `required-worker-secrets.json` にも名前を足す。切り替え・戻し方は `docs/handoff/CLOUDFLARE_PRODUCTION_MIGRATION_20261104.md`。Vercel は戻し先として 2026年11月25日ごろまで残す（Preview と Vercel Build Dry-Run の検査は残っている）
- DB／認証＝Supabase（Postgres・Auth・Storage・RLS・RPC）
- 定期実行の構成は `src/lib/cron-jobs.data.json` と `docs/render-cron-consolidation.md` を参照する。外部サービスの有効状態は記録時点と区別して確認する。オーナーニュースレターの自動月次配信は廃止（2026年7月2日決定）。
- 本番 Supabase project ref＝`xzafxiupbflvgbarrihe`。middleware の CSP `connect-src` は `NEXT_PUBLIC_SUPABASE_URL` から導出し、**env 欠落時のみ**この ref にハードコードでフォールバックする（`getSupabaseConnectSrc()`）

## 技術スタック
- Next.js（App Router）/ React / TypeScript（バージョンは package-lock.json）
- Tailwind CSS 4.3.3（既存v3 palette・可変theme・source範囲を維持。移行証拠＝docs/braces-dependency-remediation-20261003.md）
- react-hook-form 7 + `@hookform/resolvers` 5 + zod 4（バリデーション）
- Supabase＝`@supabase/supabase-js` 2 + `@supabase/ssr`（SSR Cookie 認証）
- 決済＝PAY.JP（REST API を fetch で直接呼ぶ `src/lib/payjp.ts`・ブラウザは payjp.js v2 を `src/lib/payjp-client.ts` で読み込む。SDK は入れない。Stripe は 2026年11月14日に撤去）
- メッセージング＝`@line/liff`（LIFF）・LINE Messaging API・LINE WORKS
- メール＝Resend / Web Push＝`web-push`（VAPID）
- 地図＝Leaflet + `@react-map/japan` / グラフ＝Recharts / QR＝`qrcode`
- AI＝`@anthropic-ai/sdk`（問い合わせサポート等）
- 解析＝Cloudflare Web Analytics（表示速度・Cookie なし・配信先が Cloudflare のときだけ `src/app/layout.tsx` が出す）/ GA4（`@next/third-parties` の `GoogleAnalytics`）/ Microsoft Clarity。GA4・Clarity は Cookie 同意（分析）後にだけ `src/components/AnalyticsGate.tsx` が読み込む（判定の単一ソース `src/lib/cookie-consent.ts`、Clarity の録画は公開ページだけ＝`src/lib/session-recording-scope.ts`）
- テスト＝Jest 30（jsdom）・Playwright（E2E）＋`@axe-core/playwright`（a11y・`e2e/a11y-audit.spec.ts`）・Stryker 9（ミューテーション）・fast-check（プロパティ）・k6（負荷）
- Lint＝ESLint 9 + `eslint-config-next` + 自作 `eslint-plugin-carelink-safety`。ESLint 系が要求する minimatch 3 は、修正済み minimatch 11 を同じ呼び方で使う `tools/minimatch-v3-compat` が受ける（経緯＝docs/minimatch-dependency-remediation-20261031.md）
- pre-commit は `.husky/pre-commit` を参照。環境例を検査し、gitleaks が利用可能ならステージ済み差分も検査する。不在時は警告して通過するため、コミット前の秘密検査は別途確実に実施する。

## ディレクトリ構成
```
src/
├── middleware.ts            # CSP(nonce) 付与・/mypage・/admin 認証・admin membership キャッシュ
├── app/
│   ├── layout.tsx           # ルートレイアウト
│   ├── page.tsx             # トップ
│   ├── search/ compare/ ranking/ facility/ symptom/ symptom-checker/  # 来院者向け検索・比較・施設詳細
│   ├── mypage/              # 予約者マイページ（要認証）
│   ├── admin/               # 施設オーナー／プラットフォーム管理画面（要認証）
│   ├── auth/                # ログイン・サインアップ
│   ├── liff/ intake/        # LINE LIFF・問診フォーム
│   ├── blog/ feature/ jobs/ register/  # 集客・採用・記事（/salon・/recruit は /register へ 308 転送・求人は SHOW_JOBS=false で非公開）
│   ├── robots.ts sitemap.ts # SEO
│   └── api/                 # Route Handler 群（下記「API ルート一覧」）
├── components/              # UI コンポーネント
├── lib/                     # 共通ロジック（withRoute・各種 supabase クライアント・csrf 等）
└── types/                   # 型定義
supabase/migrations/         # DB マイグレーション（本数は `ls supabase/migrations/*.sql | wc -l` で取る）
.github/workflows/           # CI（ci.yml 他・全15ファイル）。有効／無効は GitHub 側の状態＝「テスト・CI」節を見る
render.yaml                  # Render Cron Jobs（本番スケジューラの実体）
scripts/                     # 運用スクリプト・診断 SQL（diagnose-*.sql）・スキーマ fingerprint 生成
load-tests/                  # k6 負荷テスト
e2e/                         # Playwright E2E
```

## セキュリティ・共通パターン（必ず踏襲）

### API ルートの標準形＝`withRoute`（`src/lib/with-route.ts`）
Route Handler は原則 `withRoute` で包む。内部で以下を【この順序】で実行し、書き忘れを物理的に防ぐ：
1. CSRF 検証（`csrf` 既定 true・GET は false 指定）— `checkCsrf`：Origin/Referer の host が一致しなければ 403
2. レート制限（`rateLimit` 指定時）— `checkRateLimit`：Supabase RPC `check_rate_limit` を優先、失敗時は in-memory フォールバック（fail-safe・本体を 500 化させない）
3. 認証（`requireAuth: true` 指定時）— `auth.getUser()` で未認証は 401・通過時は `ctx.user` / `ctx.supabase` をハンドラへ注入
4. ハンドラ本体
5. 例外は必ず catch して 500 に変換し、`safeCaptureException` ＋ `alertCaughtError`（Slack 通知・応答は遅らせない）。catch して 500 を返すと `instrumentation.ts` の onRequestError に伝播せず Slack 通知が漏れるため、catch 経路でも明示通知する。通知は `runAfterResponse` 経由で応答後に実行される（下記「応答後に走らせる副作用の SSOT」）。
   🔴 **2026年8月20日訂正（docs/register-blocker-instructions.md §3 P0-2）**: 上記の catch は **throw された例外でしか発火しない**。ハンドラが例外を投げずに `return NextResponse.json(..., {status:500})` した場合（自前 try/catch・Supabase の `{data,error}` 判定など）は catch を素通りし、通知は 0 件だった。実測（2026年8月20日・`src/app/api/**/route.ts` 走査）で `status: 500` の return が 278箇所/122ファイル見つかり、`/api/salons` の登録失敗が誰にも気づかれなかった直接の原因になった。恒久対処として `withRoute` はハンドラの**戻り値**も見るようになり（`status >= 500` なら `alertCaughtError` を発火）、**withRoute でラップされたルートは、ハンドラが throw しても return しても通知される**。原因（cause）まで通知に載せたい場合は `withRoute` が export する `serverError(tag, cause, route)` を使う（`alertCaughtError` 二重発火はヘッダーで自動抑止）。**withRoute を使っていない route.ts はこの経路の対象外のまま**（`src/__tests__/silent-500-guard.test.ts` が既知分を台帳管理しつつ、未知の新規無音 500 を CI で検知する）。

🔴 **withRoute を使わない route.ts でも、CSRF・レート制限・本人確認は `src/__tests__/route-guard-coverage.test.ts` が機械強制する**（2026年8月22日 新設）。変更系メソッド（POST/PUT/PATCH/DELETE）を持つ route.ts は 3 点すべてを満たすか、同テストの `ALLOW` に【理由つき】で登録されていなければ CI が落ちる。理由の空欄も、消したルートの免除が残っているのも落ちる。免除して良いのは webhook（署名検証が本人性の根拠）・未ログインで使う公開フォーム・処理本体の無いスタブだけ。

### middleware（`src/middleware.ts`）
- 全応答に per-request nonce ベースの CSP を付与（`'strict-dynamic'` + nonce で `'unsafe-inline'` を script から排除）。`x-nonce` / `x-pathname` をサーバーコンポーネントへ伝搬。
- 保護パス＝`PROTECTED_PATHS = ['/mypage', '/admin']`。未認証は `/auth/login?redirect=...` へ。
- `/admin` は `facility_members` の `owner`/`admin` ロールのみ許可。`/admin/onboarding` は除外（施設未作成オーナーの作成導線を確保）。
- admin メンバーシップは Cookie キャッシュ（キー `_cm_mbr_{userId16}`・値を `ADMIN_COOKIE_SECRET` で HMAC-SHA256 署名・TTL 300 秒）。未設定時はキャッシュ無効（DB 都度確認）。

### cron 認証（`src/lib/cron-auth.ts`）
`checkCronAuth`：`Authorization: Bearer ${CRON_SECRET}` を `timingSafeEqual`（定数時間・長さ不一致は別途 false）で検証。`CRON_SECRET` 未設定は 500。

### 応答後に走らせる副作用の SSOT＝`src/lib/after-response.ts`（2026年8月12日 新設・PR#587/#588）

`runAfterResponse(task)` が唯一の登録口。**新しく「応答後に走らせたい副作用」を足すときは
`void doSomething()` と書かず必ずこれを通す。**

🔴 **なぜ必要か（本番の実害）**：サーバーレス（当時の Vercel・現在の Cloudflare Workers とも）は【レスポンスを返した時点でインスタンスを
凍結・終了してよい】ため、浮いた Promise（`void ...`）の完了は保証されない。実際に本番の
`audit_logs` は全期間 5 行しかなく、うち 4 行は DB トリガ由来で、アプリの `void writeAuditLog(...)`
83 箇所に由来する行は 1 行だけだった。

- 実装は Next.js の `after()`（Next 15.1+）。登録するだけなので**応答は遅くならない**。
- `after()` が使えない文脈（スクリプト・単体テスト）では task の完了を返すのでテストが決定的に検証できる。
- `next/server` は**遅延 require** している（先頭で import すると jsdom 環境の単体テストが import だけで落ちるため）。
- `task` は自分で例外処理すること。この関数は失敗を報告しない（報告経路自体がこの仕組みに依存するため）。
- 現在この経路に載っているのは `writeAuditLog`（`audit-logger.ts`）と `postAlert` 系（`alert.ts`）。
- `sendNotify` の呼びっぱなしは `src/__tests__/post-response-notify-guard.test.ts` が CI で止める
  （`/api/contact`・`/api/salons` 2箇所・`/api/inquiry` の受信通知が実際に取りこぼされていた）。

### 監査ログ（`src/lib/audit-logger.ts`）
重要操作は `void writeAuditLog({...})` で `audit_logs` に記録する。`void` を付ける＝呼び出し元は待たない。
内部で `runAfterResponse` を通すので、**投げっぱなしではなく応答後の実行が保証される**（上記参照）。
export は `writeAuditLog` / `getRequestContext`（Request から ip・ua を取り出す）と型 `AuditAction` / `AuditLogEntry` の 4 つだけ。
🔴 **`audit_logs` は読み書きとも service_role 専用**（2026年10月22日・`20261022230200`）。以前は施設メンバーが PostgREST から自店舗の行を全列読め、予約をキャンセル・変更した来院者の IP・UA・user_id が店舗に見えていた。監査履歴を画面に出す必要が出たら、ip・ua・他人の user_id を射影しないサーバーの API を作ること（ブラウザの SELECT 権・ポリシーを戻さない）。
変更前後は `oldValues` / `newValues` に呼び出し側が渡す（差分抽出ヘルパーは存在しない）。`AuditAction` は
`create` `update` `delete` `login` `logout` `publish` `suspend` `verify` `approve` `reject` `cancel` `confirm` `export` `booking_adjust_request` の 14 種。

### プラットフォーム管理者判定＝`src/lib/platform-admin.ts`

`requirePlatformAdmin()` が唯一の判定。`profiles.is_platform_admin`（DB カラム）が true のユーザーだけを返し、
未認証・profile 不在・false は全て `null`（フェイルセーフ）。

🔴 **環境変数 `SUPER_ADMIN_USER_IDS` 方式は廃止済み**（監査 A6b）。`admin/backup` が DB カラム方式・
`admin/features` 系だけが環境変数方式という二重化があり、環境変数側は再デプロイなしに変更できず
複数人の管理もできないため DB カラム方式へ一本化した。コード上に `process.env.SUPER_ADMIN_USER_IDS` の
参照は 1 箇所も残っていない。

### メール送信元の SSOT＝`src/lib/email-from.ts`（2026年7月31日 新設・PR#556/#558）

送信元(`from`)を組み立ててよいのはこのモジュールだけ。**呼び出し側が `process.env.EMAIL_FROM` を
直読みすることは `src/lib/__tests__/email-from-callers.test.ts` が CI で禁止している**
（送信元アドレスのハードコードも同テストが禁止）。

- `fromEnv()` … 全ての送信箇所が使う from。本番で【検証済みドメイン以外】なら
  `CareLink <noreply@carelink-jp.com>` へ強制フォールバックする。
- `newsletterFromEnv()` … ニュースレター用。同じ検証を通す。
- `resolvedFromEnv()` … 診断情報つき（`fellBack` / `rawDomain` / `domainOk`）。`email.ts` の警報判定用。
- `productionResolvedFrom()` … 常に本番基準で解決。`/api/health` の監視用。
- `RESEND_VERIFIED_DOMAINS` … Resend で verified なドメイン。ここに無い from は配信されない。

【なぜ集約したか】未検証ドメイン(`resend.dev` 等)を検知しても【警告するだけで倒していなかった】ため、
設定ミスがそのまま送信全滅に直結していた。さらに cron 5本（review-request / waitlist-notify /
customer-segment / birthday-coupon / webhook-retry）とニュースレターが `process.env.EMAIL_FROM` を
各自で組み立てて `resend.emails.send` を直接呼び、ガードを完全に迂回していた。
メール経路は送信対象が 0 件のうちは一度も実行されず、誤設定に気づけないまま初回配信で発症する。

### LINE の出し分け＝`src/lib/line-availability.ts`（PR#552/#557）

- `isLineEnabled()` … `NEXT_PUBLIC_LIFF_ID` の有無。マイページ・管理画面の LINE 項目がこれに従属。
- `isLineLoginEnabled()` … `isLineEnabled()` かつ `NEXT_PUBLIC_LINE_CHANNEL_ID` あり。
  `/auth/login` `/auth/signup` の「LINEでログイン／登録」がこれに従属。

LINE ログインは LIFF とは別チャネルで動くため、どちらか片方だけを見る判定は誤る。
【製品判断（LIFF 設定済み＝LINEを出す）】と【技術的前提（ログインチャネル設定済み）】の
両方が揃ったときだけ出す。手動フラグは使わない（戻し忘れ事故を作らないため env に従属させる）。
`src/lib/__tests__/line-availability.test.ts` が、ガードの外に `/api/auth/line` 導線が
1本も無いことまで検証する。

### 自社 LINE チャネルからの自動配信＝台帳で固定（2026年8月18日・Issue #527）

【神原さん決定（2026年7月22〜23日）】「LINE はそもそも CareLink が用意するものではない」。
各店舗が自店の LINE 公式アカウントで送るのが原則で、自社チャネルからの自動配信は増やさない。

この方針は文章としては残っていたが【コードには一切効いておらず】、口コミ依頼の撤去（PR#526）の後も
`birthday-coupon` だけが課金ゲートも設定トグルも無いまま無条件で送り続けていた。
そこで台帳＋検査にした＝`src/__tests__/cron-line-autosend-allowlist.test.ts`。

- 使ってよいのは **`booking-reminder`**（有料 entitlement `reminder_line` ＋ 施設設定の両方が真のときだけ）
  と **`webhook-retry`**（上記が積んだ失敗ジョブの再送役）の 2 本だけ。
- 台帳に無い cron が LINE を触ると CI で落ちる。**逆に台帳に載せたのに使っていない場合も落とす**
  （記載が実態から腐るのを防ぐため）。

### 離脱リスク客への自動クーポンメール＝停止（2026年10月22日・神原さん決定）

`customer-segment` cron は以前、最終来店から 60〜66 日の離脱リスク（at_risk）客へ
「500円引きクーポンコード（`BACK…`）」を**店舗名義で**自動送信していた。しかしそのコードは
予約フロー・`/api/booking` のどこにも入力欄が無く、店舗の管理画面でも確認・照合できず、
店舗は送信に同意してもいなかった（＝守れない約束を店舗の名前でしていた）。
マイページの「お知らせメール」OFF も効かず、配信停止リンクも無かった。

- **送信経路ごと撤去**した（`src/lib/customer-coupon-email.ts` を削除・cron から呼び出しを除去）。
  フラグで止めなかったのは、うっかり戻せるスイッチを残さないため。
- RFM 分類（`customer_segments` の upsert）は続けている。管理画面の顧客一覧・セグメント表示はこれを読む。
- DB 側の `reserve_/prepare_customer_coupon_email_atomic`・`user_coupon_codes`・
  `customer_coupon_email_operations` は残置（migration と shadow 検査が参照しているため。アプリからは呼ばない）。
  既に積まれたジョブがあれば `webhook-retry` が通常の email ジョブとして処理する（本番は 0 件で撤去）。
- `src/__tests__/at-risk-coupon-email-stopped.test.ts` が、src から発行・送信の入口を呼ぶ箇所が
  1 つでも戻ったら CI で落とす。**再開するなら先に**「コードを予約・店頭で使える仕組み」
  「店舗ごとの同意（既定 OFF）」「配信停止の確認と停止リンク」を揃えること。

### LINE 送信の結果は boolean ではない＝`LineDeliveryOutcome`（2026年8月18日・Issue #417）

`sendLinePush` は以前から恒久エラー（4xx＝宛先が無効・ブロック済み）と一時エラー（429・5xx）を
区別していたのに、呼び出し側へは `false` としか渡していなかった。そのため `booking-reminder` は
恒久エラーでも「失敗＝翌 run で再送」と扱い、**毎 run 必ず失敗する送信を繰り返しながら
その予約者には一生届かない**状態になり得た。

- `sendLinePushWithOutcome()` … `'delivered' | 'transient' | 'permanent'` を返す。
- `sendLinePush()` … 従来どおり boolean（`=== 'delivered'` の薄い包み）。既存の呼び出し側は無変更。
- LINE の `sendBookingReminder()` **だけ** outcome を返す（呼び出し元は cron の 1 箇所のみ）。
  恒久エラー時は claim を解放せず（無限再送を止め）、メールアドレスがあれば同じ内容を退避送信する。
  同じ予約・同じ日数のメールが既にプラン済みなら退避しない（二重送信を作らない）。

🔴 **戻り値を string 合併型にしても `if (ok)` は常に真になるため tsc は素通りする。**
実際、既定モックが `true` のままだと全件が permanent 分岐へ落ちるのに、呼び出し引数しか見ていない
既存テストは緑のままだった。分岐の**結果**を主張する検査を必ず書くこと。

### 端末に残る個人情報の後始末＝`src/lib/client-storage.ts`（2026年8月18日 新設）

退会（アカウント削除）後は `window.location.assign(window.location.origin)`（絶対 URL への全ページ再読み込み）で全リロードするが、
**リロードでは sessionStorage は消えない**。予約フローはログイン遷移の直前に下書きを保存しており、
中身は氏名・メールアドレス・電話番号・備考＝個人情報そのもの。

- `clearStoredPersonalData()` … 退会成功後、**画面遷移の前**に呼ぶ。
- `bookingDraftKey(facilityId)` … 下書きキーの組み立ての単一ソース。別の場所で `booking-draft:` を
  直書きすると消去側が知らないキーが生まれるため、`src/__tests__/withdrawal-clears-local-pii.test.ts`
  が直書きと配線外れの両方を CI で止める。
- `sessionStorage.clear()` で一括消去しないのは、他機能が同じ領域を使い始めたときの巻き添えを避けるため。
- 認証情報については全リロードで十分（ブラウザ用クライアントは `@supabase/ssr` の Cookie 方式で、
  サーバー側の `/api/account/delete` が `sb-*auth-token` を失効させている。localStorage は使っていない）。

### 「近日公開」表示の単一ソース＝`src/lib/coming-soon.ts`（2026年8月18日 新設）

オンライン前払い決済（Issue #408）とキャンセル待ち（Issue #409）は、API・テストまで整備済みだが
フロントの導線が無い（＝利用者からは存在しないのと同じ）。2026年7月5日に
「機能は完成させない。フロントには近日公開的な表示のみ出す」と決まっていたが、
**その表示だけが未実施のまま Issue の TODO に残っていた**（2026年8月18日に実装）。

文言を 1 ファイルに集めるのは、散らばると【機能を出すときにも取り下げるときにも消し漏れ、
果たされない約束が本番に残る】ため。`src/__tests__/coming-soon-notices.test.ts` が
「表示が出ていること」と「決済導線・キャンセル待ち登録 UI は出さないこと」の両方を固定する。

### 配色テーマ＝`.theme-ecru`（`src/app/globals.css` が単一ソース・2026年8月18日 新設）

店舗向けの掲載案内・登録・復旧・管理画面はベージュ＋ローズブラウン、来院者向けのトップ・検索・予約・マイページは青系に統一（2026年10月24日 本人決定）。
共用の認証画面は店舗への `redirect` で出し分け、パスワード再設定は既存の有効期限付き戻り先を読み取り、メールの許可URLは変更しない。
テーマは `LayoutSwitch` の外枠で適用し、既存 Tailwind 配色もスコープ内の変数で揃える。ロゴは青、成功・警告・エラーは意味色を維持する。
**店舗向けの入口は `/register` の 1 本だけ**（2026年10月23日 神原さん決定「店舗向けの見た目は くすみ系に統一し、
`/salon` を `/register` にまとめる。運営者の紹介・実際の掲載例は載せない」）。旧 `/salon`・`/salon/cases`・
`/salon/demo` は `next.config.mjs` の `redirects()` で `/register` へ 308 転送し、ページ実体は削除した
（`/salon/premium` は有料プランの温存ページで `notFound()` のまま・転送しない）。内部リンク・sitemap・
`llms.txt` が旧 URL を指さないことを `src/__tests__/shop-landing-unification.test.ts` が固定する。
本体は `src/components/register/RegisterLanding.tsx`（`page.tsx` は掲載エリアを DB から取って渡すだけ）。
**色コードを持ってよいのは `globals.css` の `.theme-ecru` だけ。**使用側は
`bg-[var(--ecru-bg)]` のように変数を参照する。

| 役割 | トークン | 色 | 実測コントラスト |
|---|---|---|---|
| 地色（エクリュ） | `--ecru-bg` | `#F7F3EC` | — |
| 面（アイボリー） | `--ecru-surface` | `#FFFCF9` | — |
| 罫線（ベージュ） | `--ecru-line` | `#E6DCCD` | — |
| 本文 | `--ecru-text` | `#4A4038` | 地色に 9.12:1 ／ 面に 9.87:1 |
| 副文 | `--ecru-muted` | `#6F655C` | 5.14:1 ／ 5.56:1 |
| アクセント（くすみローズブラウン） | `--ecru-accent` | `#8E6A61` | 白文字 4.79:1 ／ 地色の上 4.33:1 |
| 写真に重ねる覆い | `--ecru-scrim` | `#3A302A` | — |

🔴 **色は目で選ばず、コントラスト比を計算してから決めること。** この repo は axe の a11y 検査
（`e2e/a11y-audit.spec.ts`）を持っており、薄すぎる文字は CI で落ちる。候補に挙がった
`#7D7268`（4.24:1）と `#9C9086`（2.81:1）は AA（4.5:1）に届かないので**本文には使わない**（罫線のみ）。
🔴 **ロゴはテーマで塗り替えない。** ロゴは `:root` の `--logo`（ブランド色 `#0369A1`・地色の上で 5.36:1）で描き、
`.theme-ecru` は `--logo` を上書きしない（2026年10月23日 神原さん決定。以前はロゴが `--primary` に追従し、
`/register` でだけくすみローズになって同じサービスのロゴに見えなかった）。
写真の上の白文字は、覆い `--ecru-scrim` を 75% 以上かけた範囲にだけ置く（真っ白な画素の上でも 5.81:1）。

🔴 **`.theme-ecru` は `--primary` / `--primary-dark` も束ねている。** `.btn-primary`・
`StepIndicator`・focus リングは全て `var(--primary)` を見ているため、テーマを当てるだけで
フォーム側も同じ色に寄る。個々のボタンへ `!important` を撒くと `disabled` の灰色まで潰れる。

🔴 **ヘッダー・フッターはページの器の外（レイアウト側）にある。** ページ内で変数を上書きしても届かない。
`src/lib/shop-theme.ts` の `isEcruShopPath()` が単一の判定で、`Header.tsx` は店舗向けページで
**ロゴと「店舗ログイン」だけ**のヘッダー（来院者向けの会員登録・ログイン・施設掲載リンクを出さない）を、
`LayoutSwitch.tsx` は来院者向けの濃いフッターの代わりに `ShopFooter.tsx`（特商法・規約・プライバシー・
お問い合わせ・運営者名だけ）を出す。
`src/__tests__/ecru-theme-single-source.test.ts` が「単一ソースの実在」「使用側に色コードの
直書きが無いこと」「ヘッダー・フッターの配線」「ロゴが `--logo` のまま」を CI で固定する（直書きへ戻すと落ちる）。

⚠️ サイト全体のブランド色（`:root` の `--primary: #0369A1`）は変えていない。
トップ・検索など他のページは従来どおり。

### 業種の表示名＝`src/lib/business-type-label.ts`（2026年10月23日 新設）

業種「鍼灸院・整骨院」は画面では **「鍼灸院・整骨院・整体」** と表示する（神原さん決定：整体を含める）。
🔴 **保存値は変えない。** `business_type` は検索・`/type/acupuncture`・エリア×業種ページの結合キーで、
既存の行・外部に出回った `?type=` の URL・DB 側の受付関数（migration の業種の列挙）がこの文字列を持つ。
表示する箇所だけ `businessTypeLabel()` を通し、フォームの `<option>` は value＝保存値・表示＝表示名にする。
業種ページは `typeValue`（保存値）で検索し `typeName`（表示名）で見せる。
`src/__tests__/business-type-label-wiring.test.ts` が表示箇所の配線と migration 無変更を固定する。
許認可の表明（`LICENSE_WARRANTY_TEXT`・`src/lib/registration-consent.ts`）も整体に合わせて
「国家資格が必要な施術は、その資格を持つ者が行っている」に改めた（規約 第12条と同義・規約本文と版の指紋は不変）。

### 連携の出し分け＝`src/lib/integration-availability.ts`（PR#553）

`isAiEnabled()` / `isPaymentsEnabled()` / `isGoogleCalendarEnabled()`。
未設定の連携を「使えるように見せない」ための単一判定。

### Feature Flags（`feature_flags`）は未接続（2026年10月22日・神原さん決定）

`/admin/feature-flags` で保存する値を読んで動作を変える箇所はアプリに 1 つも無い
（`isFeatureEnabled()` / `getVariant()` / `trackAbEvent()` の呼び出し元が 0）。OFF にしても機能は止まらない。
以前の画面は「緊急停止スイッチ」「反映まで5分程度」と書いていたため、**配線はせず画面を実態に合わせた**
（各フラグに「未接続（切り替えても動作は変わりません）」、`/admin/ab-tests` は「まだ実行できません」）。
機能を止めたいときは env（`isAiEnabled()` 等）か `src/lib/feature-toggles.ts` を使う。
`src/__tests__/feature-flags-unwired-notice.test.ts` が、画面の約束の復活と「フラグを読み始めたのに表示が未接続のまま」の両方を CI で止める。

### `/api/health` の Resend プローブ（PR#556/#558）

API キーの疎通だけでなく、**Resend の `/domains` を実際に引いて送信元ドメインが verified か**を照合し、
さらに**既定値へ倒れた事実（`fellBack`）自体を NG として出す**。

- 未検証ドメイン／形式不正の `EMAIL_FROM` → `deps.resend.ok=false` → degraded → health-monitor が Issue+Slack
- `EMAIL_FROM` 未設定は誤設定ではない（既定値が妥当）ので緑のまま
- 非本番は resend.dev サンドボックスが正常系のため照合しない

【意図】メールを1通も送らずに設定の正誤を判定できるようにするため。倒す実装だけでは
「配信は救われるが設定は誤ったまま緑に隠れる」ので、倒した事実を監視に出している。

### 画像URLの2段ガード＝`storage-url-guard.ts` / `stock-image-guard.ts`

画像URLを受け取る入口は、必ずこのどちらかを通す。**どちらも通っていない入口が1つでもあると
`src/__tests__/stock-image-guard-wiring.test.ts` が CI で落ちる**（判定関数が「在るだけで
配線されていない」状態を緑にしないため）。

- `isAllowedStorageUrl(url, bucket)`（`storage-url-guard.ts`）… 自 Supabase Storage の公開
  プレフィックス限定。外部ホストを一切保存させない。`salons` / `review` の写真がこれ。
- `isStockImageUrl(url)` / `isNewStockImage(next, previous)`（`stock-image-guard.ts`）…
  任意の https URL を受け付けざるを得ない入口＝`feature_articles.image_url`（`admin/features`）と
  `facility_menus.photo_url`（`admin/menus`）で、**ストック写真サービス（Unsplash 等
  `STOCK_IMAGE_DOMAINS`）の新規保存だけ**を拒否する。

【なぜストック画像を止めるか】初期シード（`20260321000004` / `20260331000001` /
`scripts/seed-facilities.mjs`）が実店舗の写真の代わりに Unsplash URL を投入し、表示のために
`next.config.mjs` の `remotePatterns` へ `images.unsplash.com` を許可し続けるしかない状態が続いていた
（＝任意のホットリンク画像を出せる外部ホストが1つ常設されていた）。

✅ **2026年8月12日に解消済み。** 本番の全画像列24本を `scripts/diagnose-stock-images.sql` で
棚卸しして **0 件**（ストック写真が1つも残っていない）を確認し、`remotePatterns` から
`images.unsplash.com` を撤去した。許可ホストは自 Supabase Storage の1本だけ。
以後の危険は逆方向＝**うっかり足し戻す**ことなので、`stock-image-guard-wiring.test.ts` の検査も
「外すな」から「足すな」へ反転させてある（許可ホストの実値だけを見るので、経緯の説明は書き残せる）。

🔴 **`isNewStockImage` が「既存値と同一なら素通し」なのは順序依存を消すため。** 管理画面は
フォーム全体を PATCH するので、画像を変えない更新でも image_url/photo_url は必ず載ってくる。
無条件に拒否すると、ストック画像が残っている記事・メニューを一切編集できなくなり、
「本番データの掃除 → ガード投入」の順序でしか入れられなくなる。素通し条件があるので**掃除より
先に入れても安全**（掃除後は素通しする値が存在しないので挙動は変わらない）。

⚠️ **`remotePatterns` に外部ホストを足さないこと。** 載せたホストは「任意の画像を
next/image 経由で表示できるドメイン」になる。かつて未許可のまま参照して `/search`・`/ranking` の
画像が 400 で壊れた事故（2026年7月5日 実機確認）があるため足したくなるが、正しい直し方は
**画像を自 Storage へ移すこと**であって許可ホストを増やすことではない。

### Supabase クライアントの使い分け
- `createServerSupabaseClient`（`supabase-server.ts`）＝anon。公開データの読み取り専用。書き込み・ユーザー固有データに使わない。
- `createServiceRoleClient`（`supabase-server.ts`）＝service role。RLS バイパス。API ルート・cron などサーバー信頼文脈のみ。
- `createServerSupabaseAuthClient`（`supabase-server-auth.ts`）＝SSR Cookie 認証。ログインユーザー文脈の読み書き。
- `createBrowserSupabaseClient`（`supabase-browser.ts`）＝ブラウザ用。

## API ルート一覧（`src/app/api/`）
- 公開・来院者系：`public`（祝日情報）`facilities` `facility` `salons` `availability` `slots` `booking` `waitlist` `options` `symptoms` `stations` `recommendations` `ab-test` `referral` `review` `nps` `report` `favorites` `preferred-staff`（指名スタッフの登録・解除）`profile` `account` `chat` `intake` `contact` `inquiry` `unsubscribe` `health` `og` `v1` `push` `[...notfound]`（未定義 API パスの catch-all）
- 認証・LINE：`auth` `liff` `line`
- 決済：`payment`（`charge`＝予約の前払い・`receipt`＝領収書）`payjp`（`api/payjp/webhook`＝広告枠・有料オプションの月額と予約の前払いの webhook。振り分けは `src/lib/payjp-webhook.ts`）
- 管理（`api/admin/`・施設オーナー／プラットフォーム）：`bookings` `booking-status` `booking-checkout` `booking-adjust-request` `customers` `staff` `menus` `catalog` `coupons` `packages` `user-packages` `subscription-plans` `user-subscriptions` `payments-settings` `accounting-export` `settings` `facility-verify` `registrations` `jobs` `job-applications` `featured-ads` `features` `feature-flags` `blog` `platform-blog` `qa` `review-summary` `review-replies` `moderation` `newsletter` `inquiries` `line-support` `report` `gbp` `hpb-menus` `ai-support` `api-keys` `backup` `chain` `white-label` `photos` `notification-reconciliation` `mail` `reviews` `listing-verification` `special-hours`（本数は書かない。実ディレクトリとの一致は `src/__tests__/claude-md-matches-code.test.ts` が `api/admin/` 配下まで検査する）
- cron（`api/cron/`・Render Cron Jobs から Bearer 認証で起動。一覧は下記スケジュール表＝実ディレクトリと同テストが突合）：下記スケジュール参照
- 運用・監視：`alert-check`（`ALERT_CHECK_TOKEN` で保護）・`admin`（管理画面用API群は下記）
- Google 連携：`google-calendar` / Slack：`slack`

## cron スケジュール（SSOT＝`src/lib/cron-jobs.data.json`／`render.yaml` と `.github/workflows/cron.yml` に展開・UTC 指定／JST 併記）
| path | cron(UTC) | JST |
|------|-----------|-----|
| booking-reminder | `5 * * * *` | 毎時05分（JST）。**送信するのは 9時台の run（09:05）だけ**（神原さん決定 2026年10月22日「朝9時に1回だけ」・`src/lib/reminder-schedule.ts`）。他の run は送信前 claim の回収と送達結果不明の監視だけ行い `skipped` を記録する。9時の run で送れなかった分（送信失敗・時間切れ＝deferred）は自動では再送されないため、run を `error`・503 で記録し Slack に件数を警報する |
| daily-summary | `0 6 * * *` | 毎日 15:00 |
| customer-segment | `0 7 * * 0` | 日曜 16:00（RFM 分類のみ・顧客へのメールは送らない） |
| review-request | `0 18 * * *` | 毎日 03:00 |
| sync-google-ratings | `0 9 * * 0` | 日曜 18:00 |
| onboarding-followup | `0 16 * * *` | 毎日 01:00 |
| birthday-coupon | `0 14 * * *` | 毎日 23:00 |
| flag-reviews | `0 * * * *` | 毎時 |
| favorites-digest | `0 15 * * 1` | 火曜 00:00 |
| weekly-report | `10 22 * * 0` | 月曜 07:10 |
| waitlist-notify | `30 * * * *` | 毎時30分 |
| webhook-retry | `*/15 * * * *` | 15分毎 |
| hpb-menu-scrape | `20 17 * * *` | 毎日 02:20 |
| cron-heartbeat | `7,37 * * * *` | 毎時07分・37分（監視系の生存確認・`/api/health` の cron 鮮度判定に使う）。2026年11月13日から専用サービスは無く、`carelink-health-check`（5分おき・2,7,12…57分）の中で 7・37分の回だけ実行する（`MONITOR_RUNNER`・`src/lib/cron-dispatch.mjs`） |
| threads-backfill | `50 * * * *` | 毎時50分（記事公開時のインライン Threads 投稿が transient 失敗した場合の自己修復） |
| threads-token-refresh | `25 5 * * 3` | 水曜 14:25（Threads 長期トークン更新・60日失効に対し週次で更新） |
| schema-drift-check | `40 17 * * *` | 毎日 02:40 |

オーナーニュースレターの自動月次配信は廃止した（神原さん確定 2026年7月2日「お知らせがある時のみ」）。旧 `/api/cron/newsletter-digest` エンドポイント・専用ワークフロー `newsletter-digest.yml`・発火監視 `monthly-batch-watcher.yml` はすべて削除済み。全店に同一の全プラットフォーム集計（「新規予約 N」等）を一斉配信していた作りを根本から廃止した。ニュースレター配信は管理画面 `/admin/newsletters` で任意の件名・本文を作成し「今すぐ配信」する手動運用のみ（`api/admin/newsletter`・`api/admin/newsletter/[id]` action=send）。台帳テーブル `newsletter_send_log` は孤児化するが、`schema-drift-check` との整合のため DB・マイグレーション・スナップショットは残置（無害）。

### 🔴 cron の現状を確認する際の注意（以下は2026年8月12日の観測記録）

当時の有効状態やサービス数を現在の実態と決めつけない。構成・集約の正は `src/lib/cron-jobs.data.json` と `docs/render-cron-consolidation.md`。必要な作業では実際の有効状態とログを確認し、完了済みの切替・旧サービスの停止・初回確認を重複実行しない。

【経緯】public repo の GitHub Actions scheduled workflow は GitHub が有料/private を優先し大幅に間引く（実測で cron.yml 最大176分・health-monitor 最大283分の空白）。恒久解として `render.yaml`（Render Cron Jobs・当初は機能ごとに独立サービス16本。現在は統合 dispatcher（`scripts/cron-dispatch.mjs` の quarter-hour／hourly／calendar）3サービス＋`carelink-health-check` の計4サービス＝構成の正は `render.yaml` と `docs/render-cron-consolidation.md`・SSOTは `src/lib/cron-jobs.data.json`、`src/__tests__/render-yaml-drift.test.ts` がドリフト検知）へ移行した（PR#382）。移行期間中は GitHub Actions + pg_cron + Render の三重化だったが、2026年7月29日に神原が `select cron.unschedule(jobname) from cron.job where jobname like 'carelink-%';` を実行し【pg_cron を撤去済み（15ジョブ全て解除・戻り値 true を確認）】。

【2026年8月12日時点の実態（GitHub API `GET /repos/jimuin0/carelink/actions/workflows` で確認）】
- 実働しているのは【Render のみ】。根拠＝(a) pg_cron 撤去後も cron_logs が SSOT どおりの間隔で記録され続けている（webhook-retry 15分毎・cron-heartbeat 30分毎＝毎時07分/37分・flag-reviews 毎時）、(b) 下記のとおり GitHub Actions 側は無効化されていて発火し得ない。
- 🔴 **`cron.yml` / `health-monitor.yml` / `deploy-watch.yml` は GitHub 上で `state: disabled_manually`＝発火しない**（無効化日時は workflow の `updated_at`：health-monitor と deploy-watch が 2026年7月25日、cron.yml が 2026年7月29日）。**ファイルが `.github/workflows/` に在ることを「保険が効いている」と読まないこと。** 3本とも Render 側に等価物があるため運用の穴は無い（2026年8月12日時点。現在は統合 dispatcher 3サービスが cron 全件を起動し、`carelink-health-check` が外形監視を担う）。再び保険として使いたい場合は、ファイルを足すのではなく GitHub の Actions 画面で **Enable workflow** する必要がある。
- health-monitor.yml の Render 代替は `carelink-health-check`（`scripts/health-check.mjs`・5分毎）。

【将来 GitHub Actions を撤去する場合の注意】`.github/workflows/cron.yml` を削除すると `src/__tests__/cron-jobs-drift.test.ts`（SSOT ↔ cron.yml の三重管理ドリフト検知）が丸ごと成立しなくなる。同テストの削除または render.yaml 基準への作り替えをセットで行うこと。ドリフト検知自体は `render-yaml-drift.test.ts` が引き継げる。

【調査時の鉄則】新セッションで cron の挙動を調べる時は、まずどのスケジューラが実際に動いているかを実データで確認してから議論すること。**最初に見るのは workflow の有効／無効**（`gh workflow list --all` または `GET /repos/jimuin0/carelink/actions/workflows` の `state`）で、次に Render Dashboard／`cron_logs` の実記録／`select * from cron.job`。`gh run list --workflow=cron.yml` は「無効で発火していない」と「間引かれて発火していない」を区別できないので、これ単独で結論を出さない。なお `cron_logs` の `status='skipped'` は「処理対象0件＝正常」であり失敗ではない（集計時に error と混同しないこと）。

## DB スキーマ（主要テーブル・`src/lib/schema-snapshot.json` が正）

医療分類は `src/lib/medical-business-types.ts` に定義し、既存の `salons.business_type` / `facility_profiles.business_type` に施設区分または主な診療科を保存する（単一選択）。複数科は病院・クリニック区分＋紹介文を使う。分類追加時は `setup_facility_from_registration` のSQL許可値も同期し、`medical-business-types.test.ts` とロールバック専用の `facility-setup-fixtures.sql` で確認する。`20261024090000_medical_business_types.sql` は列・表・権限を増やさず許可値だけを追加する。

テーブル数は書かない（DROP/追加のたびに腐るため）。実数はこれで取る：
`node -e "console.log(Object.keys(require('./src/lib/schema-snapshot.json')).length)"`
本番の実数は PostgREST の OpenAPI（`GET {SUPABASE_URL}/rest/v1/`）の `definitions` を数える。両者が食い違えばドリフト。

- 予約：`bookings` `booking_waitlist` `booking_calendar_events` `facility_daily_capacity` `facility_booking_suspensions`
- 施設：`facility_profiles` `facility_members` `facility_menus` `facility_photos` `facility_certifications` `facility_symptoms` `facility_qa` `facility_reviews` `facility_cancel_policies` `facility_line_settings` `facility_notification_settings` `facility_reminder_settings` `facility_entitlements` `facility_inquiries`
- 顧客：`customers` `customer_visits` `customer_segments` `salon_customer_notes` `profiles` `favorites`
- メニュー／クーポン／パッケージ：`coupons` `coupon_menus` `menu_staff` `option_catalog` `hpb_menu_durations` `package_usage_logs`
- 決済・購読：`featured_slots` `subscription_plans` `user_subscriptions` `subscription_usage_logs` `facility_entitlements` `facility_payjp_customers` `featured_slot_payjp_subscriptions` `facility_option_payjp_subscriptions` `booking_payjp_charges` `payjp_webhook_events`（PAY.JP 側の ID は service_role 専用の別表に置く）。旧 Stripe の表・列は 2026年11月14日に撤去した（本番で 0 行を確認・migration `20261114120000`）
- 採用・集客：`job_postings` `job_applications` `job_seekers` `facility_jobs` `blog_posts` `blog_authors` `platform_blog_posts` `feature_articles` `area_seo_contents` `areas`
- レビュー・モデレーション：`public_reviews` `review_replies` `review_helpful` `moderation_queue` `nps_surveys`
- 通知・連携：`line_user_links` `line_notification_logs` `push_subscriptions` `google_calendar_tokens` `newsletter_subscriptions` `newsletter_campaigns` `newsletter_send_log` `email_unsubscribe_tokens` `birthday_notifications`
- 基盤：`audit_logs` `cron_logs` `rate_limit_buckets` `payjp_webhook_events` `webhook_retry_queue` `api_keys` `feature_flags` `features` `ab_test_events` `referral_codes` `referral_uses` `contacts` `contact_replies` `intake_form_templates` `intake_form_responses` `daily_revenue_summary` `gbp_posts` `gbp_audit_cache`

`schema-drift-check` cron が本番スキーマと `schema-snapshot.json` の差分を毎日 JST 02:40 に検知（マイグレーション未適用による無音バグの発症前予防）。CI の Contract Tests（`jest.config.contract.js`）も staging のドリフトをゲートする。

## 環境変数（コード内 `process.env` 参照から抽出）
| 変数名 | 用途 |
|--------|------|
| NEXT_RUNTIME | Next.jsが設定する実行環境。nodejsの場合のみ、起動時にNode.jsの実行バージョンを管理者用ログへ記録する。手動設定は不要 |
| NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY | Supabase（本番必須）。Vercel の Preview には 2026年10月25日から**本番の公開 URL と anon キーだけ**を入れている（公開閲覧の確認用・`docs/handoff/CPU_PREVIEW_CAPABILITIES_20261025.md`）。service-role が無い Preview は `isPublicReadOnlyPreview()` で公開閲覧専用になり、`isPreviewRestricted()`（`src/lib/preview-capabilities.ts`）が middleware と `withRoute` で**ログイン・会員/店舗画面・変更系メソッドを 403 で止める**（本番の Auth・データへ Preview から触れないため。2026年10月28日）。資格情報の無いビルドは `hasSupabasePublicEnv()`（`src/lib/supabase-build-env.ts`）で事前生成を省いて通る |
| SUPABASE_SERVICE_ROLE_KEY | service role（cron／管理 API のサーバ側 DB 操作・RLS バイパス・**本番必須**）。**Vercel の Preview には設定しない**（上の行と同じ理由。本番の secret をプレビューへ再登録しない） |
| NEXT_PUBLIC_APP_URL / NEXT_PUBLIC_BASE_URL / NEXT_PUBLIC_SITE_URL | 本番ベース URL（リダイレクト・OGP・sitemap 等） |
| ADMIN_COOKIE_SECRET | /admin membership キャッシュの HMAC 署名鍵（未設定でキャッシュ無効） |
| CARELINK_EDGE | 配信先が Cloudflare Workers のとき `cloudflare`（`wrangler.jsonc` の vars で設定）。`src/lib/client-ip.ts` が `cf-connecting-ip` を最優先にし、Cloudflare が上書きしない `x-real-ip` を信じなくなる。Vercel では設定しない（設定すると利用者が送った `cf-connecting-ip` を信じてしまう） |
| SALON_REGISTRATION_V2_ENABLED | 受付v2の段階導入フラグ。未設定は無効。写真・原子的claim・migrationとE2Eのrelease gateが揃うまでtrueにしない。無効時は新規準備APIを404で停止するが、既発行intentの状態照会は本人確認・有効期限の検証を維持して利用可能。受付結果不明時の安全な照合を閉じない |
| CRON_SECRET | Render Cron Jobs → `/api/cron/*` の Bearer 認証（未設定で全 cron 500・不一致で 401・`src/lib/cron-auth.ts`） |
| CARELINK_CRON_DISPATCH_FROM | 統合 cron dispatcher の切替時刻（UTC・`YYYY-MM-DDTHH:MM:00Z`・`src/lib/cron-dispatch.mjs` の `cutoverTime`）。未設定なら旧ジョブを全て維持、形式不正は throw。`carelink-cron-env` で供給。手順は `docs/render-cron-consolidation.md` |
| CARELINK_BASE_URL | Render cron dispatcher が叩く本番ベース URL（`src/lib/render-cron.mjs` の `resolveCronEndpoint`・未設定は throw。`render.yaml` の envVarGroup `carelink-cron-env` で全 cron サービスへ供給） |
| RESEND_API_KEY | メール送信（未設定でメール系 cron は送信スキップ） |
| EMAIL_FROM | 送信元。本番では検証済みドメイン以外だと既定値へ強制フォールバックする（`src/lib/email-from.ts`） |
| NEWSLETTER_EMAIL_FROM | ニュースレター専用の送信元。未設定なら `CareLink <newsletter@carelink-jp.com>`。EMAIL_FROM と同じ検証を通る |
| OPERATOR_NOTIFY_EMAIL | 運営向けメール通知の宛先（カンマ区切りで複数可・`sendOperatorNotification`）。未設定なら送信せず false |
| NEWSLETTER_UNSUBSCRIBE_SECRET | ニュースレター配信停止リンクの HMAC 署名鍵（手動配信 `api/admin/newsletter/[id]`／`unsubscribe` 共通・一度設定したら変更しない） |
| PAYJP_SECRET_KEY / PAYJP_WEBHOOK_TOKEN / NEXT_PUBLIC_PAYJP_PUBLIC_KEY / PAYJP_FEATURED_PLAN_ID | PAY.JP の決済（2026年11月14日に Stripe から移行）。前 3 つが揃うと予約の前払い（`/api/payment/charge`）・有料オプションの月額（`/api/options/checkout`・プランはオプションと税込月額ごとに自動作成）・webhook が動く（`isPaymentsEnabled()`）。広告枠（`/admin/featured-ads`）の月額サブスク（2026年11月13日・点検 B2-1）はさらにプラン ID が要る（`isPayjpEnabled()`）。秘密鍵（`sk_`）・webhook の照合トークン（`whook_`・`X-Payjp-Webhook-Token`）・payjp.js の公開鍵（`pk_`・ビルド時に埋め込む公開値＝GitHub のリポジトリ変数）・税込 10,780 円/月のプラン ID。揃わない間は購入 UI・API を出さない（`src/lib/integration-availability.ts`）。未設定でも配信は止めたくないので `tools/cloudflare/required-worker-secrets.json` には載せない。申込時に PAY.JP のプラン金額が税込表示と一致するかを確かめ、食い違えば売らない |
| LINE_CHANNEL_ACCESS_TOKEN_CARELINK / LINE_CHANNEL_SECRET / LINE_CHANNEL_SECRET_CARELINK / LINE_CUSTOMER_CHANNEL_ACCESS_TOKEN / LINE_CUSTOMER_CHANNEL_SECRET / LINE_LOGIN_CHANNEL_ID / NEXT_PUBLIC_LIFF_ID / NEXT_PUBLIC_LINE_CHANNEL_ID | LINE Messaging／LINE Login／LIFF。`*_CARELINK` は店舗用の公式アカウント（相談窓口・@549rbbyi）、`LINE_CUSTOMER_CHANNEL_*` は来院者向け（予約通知・@927zbsut・`/api/line/webhook`）。未設定なら来院者への LINE 通知は送らない（2026年11月27日 本人決定） |
| LINE_WORKS_BOT_ID / LINE_WORKS_CLIENT_ID / LINE_WORKS_CLIENT_SECRET / LINE_WORKS_PRIVATE_KEY / LINE_WORKS_SERVICE_ACCOUNT | LINE WORKS 連携 |
| SLACK_BOT_TOKEN / SLACK_SIGNING_SECRET / SLACK_DEFAULT_CHANNEL / SLACK_ADMIN_CHANNEL_ID | Slack 通知・スラッシュコマンド署名検証。Render の `carelink-health-check` は共有グループ `slack-gyomu-bot`（`SLACK_BOT_TOKEN`・`SLACK_ADMIN_CHANNEL_ID`）から受け取り、`SLACK_DEFAULT_CHANNEL` が無ければ `SLACK_ADMIN_CHANNEL_ID` へ通報する |
| GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_MAPS_API_KEY | Google カレンダー連携・地図 |
| ANTHROPIC_API_KEY / CLAUDE_API_KEY / CLAUDE_MODEL / LINE_SUPPORT_CLAUDE_MODEL | AI サポート・LINE返信案（既存Claudeモデルを明示） |
| LINE_SUPPORT_ENABLED / LINE_SUPPORT_DESTINATION | LINE相談機能の有効化・署名済みWebhookの宛先照合 |
| AI_CHAT_DAILY_REQUEST_LIMIT | AI共有24時間上限。省略時100、正整数1〜100000。無効値は外部API開始前に停止 |
| RECAPTCHA_SECRET_KEY | reCAPTCHA 検証 |
| VAPID_PRIVATE_KEY / NEXT_PUBLIC_VAPID_PUBLIC_KEY | Web Push |
| NEXT_PUBLIC_GA_ID / NEXT_PUBLIC_CLARITY_ID | GA4／Clarity（空なら無効） |
| NEXT_PUBLIC_GSC_VERIFICATION_APEX | Search Console 所有権確認 |
| NEXT_PUBLIC_RECAPTCHA_SITE_KEY | reCAPTCHA のサイトキー（未設定なら検証をスキップ＝bot 対策は rate limit のみ） |
| ALERT_CHECK_TOKEN | `/api/alert-check` の Bearer 認証（未設定で 500） |
| ADMIN_HEARTBEAT_URL / ADMIN_HEARTBEAT_TOKEN | 管理画面ハートビートの送信先とトークン（未設定で送信しない・`src/lib/admin-heartbeat.ts`） |
| THREADS_USER_ID | Threads 自動投稿の投稿先ユーザーID（未設定なら投稿は `skipped`＝正常扱い）。**アクセストークンは env に置かない**（60日で失効し `threads-token-refresh` cron が自動更新するが、env はコードから書き換えられないため）。トークンは `threads_credentials` テーブルに入る（RLS 有効・許可ポリシー無し＝service role のみ読める） |

テスト専用の隔離fixtureは `CI`・`GITHUB_ACTIONS`・`PLAYWRIGHT_BASE_URL` でGitHubのローカル実行対象を確認し、`PATH` を使って固定Dockerコンテナの保守用データを準備する。本番のアプリ設定には追加しない。fixtureは `example.invalid` の合成申込だけを受け付け、過去申込の同意NULLを保持する。

## テスト・CI（`.github/workflows/ci.yml`）
- Lint & Type Check：`npm run lint`・`npm run lint:debt`・`npx tsc --noEmit`。他の検査も含め現行のjob定義を確認する。
- Unit Tests + Coverage：`npm run test:coverage:ci`。`jest.config.js` の `coverageThreshold`＝branches【100】/ lines 80 / functions 75 / statements 80。測定対象＝`src/lib/**/*.ts` ＋ `src/app/api/**/*.{ts,tsx}`（JSX を返す Route Handler の測定漏れ防止）＋ `src/lib/**/*.mjs`（Render cron dispatcher の純粋ロジック `render-cron.mjs` もゲート対象）、`src/**/*.d.ts` は除外。下回ると Coverage Gate で fail。
- E2E（Playwright）：`.github/workflows/ci.yml` の使い捨てローカルSupabase・契約検査と `node scripts/run-ci-e2e.mjs` を参照。CIはHTTPSの隔離環境でビルドし、chromium・Mobile Safari（WebKit）と認証用等の各プロジェクトを実行する。単独の `npm run test:e2e` 成功をCI全体の合格と扱わない。
- Security Audit：`npm audit --audit-level=moderate`。秘密検査の範囲は `.github/workflows/ci.yml` と `.husky/pre-commit` を確認する。
- Contract Tests（staging drift gate）：`npm run test:contract`（`jest.config.contract.js`）
- 他ワークフロー（`.github/workflows/` は全 14 ファイル＋Dependabot の動的ワークフロー 1 本）。**有効／無効は GitHub 側の状態なのでファイルの有無や過去の観測で判断しないこと**：
  - **有効**：`schema-fingerprint.yml`（push/PR で migration からスキーマ期待値を再生成し陳腐化を検査）・`migration-apply-reminder.yml`（PR に新規 migration があれば本番適用を促す）・`mutation-l4.yml`（Stryker・週次 日曜 JST 03:00）・`dependency-update.yml`（依存更新・週次 月曜 JST 09:00）・`vercel-preview-build.yml`（PR で `vercel build` ドライ実行・repo variable `ENABLE_VERCEL_PR_BUILD == 'true'` のときだけ動く）・`deploy-cloudflare.yml`（main の CI 成功後に本番 Worker へ配信し、本番の version が配信したコミットになるまで確認する。公開設定はリポジトリ変数 `NEXT_PUBLIC_*`・`CLOUDFLARE_ACCOUNT_ID`、トークンは secret `CLOUDFLARE_API_TOKEN`）・`cron-constraints.yml` / `anon-write-policy-lint.yml` / `secdef-search-path-lint.yml` / `actionlint.yml`（いずれも `paths:` 絞り込み付きの静的ガード）
  - **無効（`disabled_manually`）**：`cron.yml` / `health-monitor.yml` / `deploy-watch.yml`（上記「cron の現状」参照）
  - **手動実行だけ**：`vcr-image-retention.yml`（2026年11月2日に自動実行を止めた。下記「既知の罠」参照）
- ニュースレターの自動月次配信ワークフロー（`newsletter-digest.yml`・`monthly-batch-watcher.yml`）は廃止・削除済み（配信は管理画面から手動のみ）

## 既知の罠（コード変更前に確認）

- 【🔴 Next.js は 16.3.0 以上を維持する。15.5 系には「子→親のクライアント遷移が RSC ペイロード約29KB 超で【無音失敗】する」不具合がある】2026年8月13日に実測で特定。`/admin/jobs/new` や `/admin/jobs/applications` から一覧 `/admin/jobs` へ戻る `<Link>` / `router.push` が、**URL も画面内容も変わらず、JS エラーも出ないまま何も起きない**。ユーザーには「押しても反応しない」としか見えない。`new` と `[id]/edit` を持つ管理画面（求人・ブログ・カタログ・クーポン・スタッフ・プラットフォームブログ）はすべて同じ構造なので、掲載件数が増えた施設で必ず発症する。求人作成では遷移しないためユーザーが再送信し、**POST は毎回成功するので重複した求人が作られる**（ローカル再現で32件積み上がるのを DB で実測）。
  - **A/B/A 対照で確定**：同一コード・同一データで Next のみ入れ替え。15.5.21 🔴 / 15.5.23（15系最新パッチ）🔴 / **16.3.0 ✅**（`/admin/blog` 58,543B・`/admin/jobs` 40,493B とも 200〜250ms で遷移）。閾値は求人を1件ずつ増やす二分探索で **28,687B 成功 / 30,641B 失敗**。16.3.0 では **455,229B（旧閾値の14.9倍）でも 336ms で成功**＝閾値が上がっただけではない。
  - **無実を確認した要素**（すべて対照実験で否定）：middleware・プリフェッチ・`router.refresh()`・POST/フォーム/react-hook-form・サーバ描画（直接ロードは正常）・ネットワーク（素の `fetch` は全バイト読める）。サブツリー外（`/admin/menus → /admin/jobs`）は 37ms で成功する。
  - **機械強制**：`src/__tests__/next-version-floor.test.ts` が package.json の要求と **実際にインストールされた版**の両方を検査（宣言と実体の乖離を防ぐ）。挙動側は `e2e/admin-large-list-nav.spec.ts`（2026年10月23日に求人非表示に伴い `/admin/blog` へ付け替え）が、閾値を大きく超えるデータを seed したうえで**ペイロードが本当に閾値を超えていることを測ってから**遷移を検証する（seed が効かなくなった時に緑のまま素通りしない）。両方とも負の対照つきで、Next 15 へ戻すと実際に落ちることを実測済み。
  - ⚠️ **`admin-jobs.spec.ts` だけでは検出できない**。求人を1件しか作らずペイロードが閾値の下に収まるため、不具合があっても通る回がある（実際 CI で3回中1回だけ通り原因究明を遅らせた）。
  - ⚠️ **Next 16 で `next lint` は削除された**。`npm run lint` は `eslint src e2e` を使う（2026年11月3日に `e2e` を追加。以前は `src` だけで、E2E の型の抜け・不要な無効化コメントが CI で見逃されていた。`next lint` に戻すと `next <dir>` と解釈され "Invalid project directory" で CI が落ちる）。移行時に両者の出力が **75 warning・0 error でファイル/行/列/規則まで完全一致**することを機械比較で確認済み。
  - ⚠️ Next 16 のビルドは `tsconfig.json` を自動更新する場合がある。移行時の `jsx: preserve → react-jsx` と `.next/dev/types` include 追加は当時の記録であり、現在の依存関係は `package-lock.json` を確認する。
- 【🔴 Next 16 は viewport に入った `<Link>` の【動的ルートのデータまで】先読みする。一覧を持つ画面はそのまま上げると「表示しただけで」SSR が十数回走る】2026年8月14日に実測。同一コード・同一データで Next の版だけを入れ替え、トップ `/` の load イベント以降に開始した通信を計測：**15.5.23 = 0 本 / 16.3.0 = 85 本（うち RSC ページ先読み 20 本）**。CareLink のトップは業種・地方・47都道府県・主要都市・こだわり条件と「数で広がる」導線を持つため、`/search`（ビルド出力 `ƒ`＝オンデマンド SSR・実 DB クエリ）のレンダリングが**閲覧 1 回につき十数回**走っていた。モバイルでは `/mypage/*`（middleware の保護対象＝先読みのたびに `auth.getUser()`）まで先読みされていた。
  - **E2E がこれを正しく検出して落ちた**（`accessibility.spec.ts` の `waitForLoadState('networkidle')` が 30 秒で settle しない）。テストの過敏ではないので `networkidle` を弱める方向で消さないこと。
  - 対処＝`src/components/BrowseLink.tsx`（`prefetch={false}` を既定にした `next/link` の薄いラッパ）を作り、一覧・回遊リンクを描くコンポーネントで `import Link from '@/components/BrowseLink'` に差し替えた（JSX は無変更）。**実測 20 → 4 本**。高意図の導線（登録 CTA 等）は `next/link` のまま先読みさせている。
  - ⚠️ `next.config.mjs` の `partialPrefetching: true` でも同種の効果が得られるが、**`cacheComponents: true`（PPR/`use cache` への全面移行）が前提**なので採らなかった。
  - 機械強制＝`e2e/home-prefetch-fanout.spec.ts`。個々のリンクに `prefetch={false}` が書いてあるかは**見ない**（列挙は次に足される一覧を守らない）。**トップ全体で何本のページ先読みが出たか**という外形だけを見るので、新しい一覧を足して先読みが復活すれば何であっても赤くなる。空振り防止として「計測機構が要求を観測したか」と「一覧リンクが実際に描画されたか」を併設してある。
  - ⚠️ **ローカル計測の偽陰性に 2 回踏んだ。** `.next` を消して再ビルドしても**古い `next start` が生き残っている**と、消えたチャンクを配って 500 になり、`ssr:false` の `HomeBelowFold` が描画されないまま「先読み 0 本」に見える。`pkill -f "next start"` は**自分のシェルにもマッチして落ちる**ので使わない。`/proc` の cmdline で `next-server` を特定して落とし、`お役立ちコラム` 等が描画されていることを確認してから数えること。
- 【Vercel 配信時代の記録・2026年11月11日に本番は Cloudflare へ移行済み】
- 【🔴 Vercel Hobby の配信イメージ上限（1 リポジトリ 50 個）に達すると、ビルドは通るのに本番へ出せなくなる】2026年10月28日、`dockerfile` リポジトリ（Container Runtime の配信ごとに 1 個積まれる・1日 約10個）がちょうど 50 個に達し、push が `repository has reached the maximum allowed number of images` で拒否されて本番配信が失敗した（課金ではなく上限。日次ビルド枠とは別物）。同日に本人承認のうえ古い 25 個を削除して復旧。再発防止は `.github/workflows/vcr-image-retention.yml` → `scripts/prune-vcr-images.mjs` で、直近 20 個・作成から 24 時間未満・稼働中の本番（`/api/health` の version）・直近 10 回分の本番配信を残して古いものを消す。本番の版が確認できなければ何も消さずに失敗する。長期の鍵は置かず、GitHub の OIDC を Vercel の短命トークンへ交換して終了時に失効させる（前提＝Vercel の team 設定に VCR 用 OIDC ポリシー、repo variable `VERCEL_TEAM_ID`）。🔴 **2026年11月2日 本人決定で自動実行（main への push・毎日）を止めた**（OIDC ポリシーは作らない。Cloudflare へ移ると Vercel を使わなくなるため）。今は、配信イメージが 40 個に近づいたら `scripts/prune-vcr-images.mjs` の選定で候補を出し、本人の承認を得てから `vercel vcr image rm` で手で消す（記録は `docs/handoff/DB_EXTENSIONS_AND_VCR_REVIEW_20261029.md`）。配信失敗のログに上記の文言が出たら、まず配信イメージの数を数える。
- 【🔴 Vercel Hobby の日次ビルド枠を実際に使い切ると24時間デプロイ不能になる】2026年7月29日、1日に9マージ＋7PR起票を行った結果 `Deployment rate limited — retry in 24 hours` が発生した。本番は既存デプロイで動き続けるが、この間は【緊急修正を出せない】。神原さんの判断で【Hobby を継続】（同日）。恒久対策として `vercel.json` の `ignoreCommand` に `scripts/vercel-should-build.sh` を配線し、配信物に影響しない変更（`supabase/migrations/` ・`.github/` ・`docs/` ・`e2e/` ・ルート直下の `.md` ・テストファイル・判定スクリプト自身と CI 専用の PostgREST 検査）だけならビルドをスキップする。比較元は【最後に成功した配信】（`VERCEL_GIT_PREVIOUS_SHA`。Preview の初回は稼働中の本番の版）なので、途中で配信に失敗したアプリ変更を後続の文書変更で隠さない。本番は、その最後に成功した配信が `/api/health` の稼働中の版と一致するときだけ省略する（昇格・未昇格の成功配信のアプリ変更を隠さないため。2026年10月31日の敵対レビューで追加）。本番は止まっていることが多く起動に5〜6秒かかるため、`/api/health` は1回15秒・2回まで待つ（2026年11月1日。5秒では #879 の文書だけの配信でも時間切れでビルドしていた）。省略しても GitHub では緑の success になるので、判定の中身はビルドログの `判定情報:` 行で確認する。文書だけの push では設定変更が反映されない（手順は `docs/MANUAL.md` 5.1）。🔴 **Vercel では `.vercelignore` が `.git` を取り除くため、判定に git は使えない**（2026年10月30日に実測。#851 の導入以来、git に頼った判定は一度も働かず、本番・Preview とも毎回ビルドしていた）。変更ファイルは GitHub の比較 API（比較元…`VERCEL_GIT_COMMIT_SHA`）から取り、取得失敗・別系統・途切れた一覧などは必ずビルドに倒す。判定が緩む改変と git 依存の復活は `src/__tests__/vercel-build-skip.test.ts`（`.git` の無い場所で実行する）が CI で止める。作業時は【1日のマージ数を意識し、複数の修正はできるだけ1本のPRにまとめる】。
- 【`src/app/**/route.ts` は HTTP メソッド（GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS）と一部 config 以外を export できない】。共有ヘルパー関数を route.ts に足すと `tsc --noEmit`・`jest`・lint は通るのに `next build`（＝Vercel デプロイ・E2E も内部で依存）だけ `"xxx" is not a valid Route export field` で Failed to compile する。Unit/Lint/Contract/Security 全 pass なのに Vercel/E2E だけ fail する場合は、まず `npx next build` をローカル実行してこれを疑う。共有関数は `src/lib/*.ts` に置き route.ts はメソッドのみ import して使う。
- Supabase の embed 名（例 `menu:facility_menus(name)`）を変更したら、対応する jest テストの mock も同じキー名に合わせること。ずれると route 側の分岐（`Array.isArray` 三項等）の片側が実行されず、テスト自体は pass するのに `coverageThreshold.global.branches=100` が崩れて CI が fail する。
- 【🔴 PATCH で `.update({ ...parsed.data, X: parsed.data.X || null })` と書かない＝送られていない列を無言で消す】zod の `.optional()` は未指定キーを出力オブジェクトに含めないため、spread の【後ろ】に置いた明示キーが常に勝ち、その列を含まないリクエストでも必ず `null` が書き込まれる。本番で実害が出ていた実例2件：`/admin/menus` の並び替え(↑↓)は `{ sort_order }` だけを送るので**並び替えるだけでメニュー写真が消え**、`/admin/features` の公開トグルは `{ is_active }` だけを送るので**トグルするだけで特集記事の画像が消えていた**（どちらも「保存した覚えが無いのに画像だけ消える」ため発覚が遅れる）。正しい形は `blog/[id]` などが採っている「未定義なら足さない」：`const updatePayload = { ...parsed.data }; if (parsed.data.X !== undefined) updatePayload.X = parsed.data.X || null;`。`src/__tests__/partial-update-clobber-guard.test.ts` がこの書き方の再発を CI で止める（INSERT は対象外＝新規作成では既定値に倒すのが正しい）。
- 【🔴 RLS は列を絞れない。「その施設のメンバーか」だけのポリシーは全列の書き換えを許す】`facility_reviews_member_update` は施設メンバーであることしか見ておらず、管理画面が実際に使うのは `status`（公開／非表示）だけなのに、PostgREST を直に叩けば **客が書いた `rating` と `comment` まで書き換えられた**（集計トリガが平均点を再計算するので、星の書き換えはそのまま評価点の水増しになる）。列を絞る手段は RLS ではなく【列レベル GRANT】しか無い（`GRANT UPDATE (status) ON facility_reviews TO authenticated`）。2026年8月22日の migration `20260822000001` で是正済み。同じ形の穴として `reports` は「どこかの施設のオーナーであること」しか見ておらず、**全施設の通報を通報者の IP つきで読め、削除もできた**（アプリ側に読み取り経路は 1 本も無いので service_role 専用へ落とした）。新しいポリシーを書くときは「行を絞る条件」と「触ってよい列」を別々に考えること。同じ形の穴として `facility_qa` は INSERT ポリシーが「自分の user_id か」しか見ておらず、ログインした人なら誰でも `answer`・`status='answered'`・`is_public` を書いて**施設名義の偽回答を公開できた**（2026年10月22日に是正。質問は `/api/facility/qa`、回答は `/api/admin/qa` の RPC だけ。`20261022230100` で列と WITH CHECK を絞り、デプロイ後に `20261022230300` でブラウザの INSERT 自体を撤回する。`supabase db push` は保留分を一括適用するので、`20261022230300` を含めない状態で push → デプロイ → 含めて push の 2 回に分ける）。
- 【🔴 `facility_profiles` と `api_keys` は SELECT 権が【列単位】。列を足したら GRANT も足す・`select('*')` は書かない】（2026年11月13日・点検 B9-1 / B7-20）。`facility_profiles.stripe_account_id` を anon / authenticated から、`api_keys.key_hash` を authenticated から隠すため、表単位の SELECT を外して残りの列を列単位で付け直した（`20261113110100` / `20261113100100`。表単位の SELECT が残っている限り列の REVOKE は効かない）。**列単位 GRANT の下では `select('*')` は 42501 で落ちる**ので、ブラウザ権限で `facility_profiles` を読むときは `src/lib/facility-profile-columns.ts` の `FACILITY_PROFILE_READABLE_COLUMNS` を使う。**列を足す migration には必ず `GRANT SELECT (新しい列) ON public.facility_profiles TO anon, authenticated;`（api_keys なら `TO authenticated`）を書き**、`facility-profile-columns.ts` にも足す。漏れは `src/__tests__/facility-profile-columns.test.ts`（schema-snapshot との突合・`select('*')` の再混入）が CI で止める。
- 【🔴 RLS は【書き込みポリシーの不在】も無音の機能欠落になる】`review_replies` は公開読みポリシー 1 本だけで INSERT ポリシーが無く、管理画面の口コミ返信（ブラウザの authenticated クライアントから INSERT）は**押すたびに必ず失敗していた**。（2026年10月22日以降、返信の公開・編集・削除は `/api/admin/review-replies` → service_role 専用 RPC に一本化した。RPC の追加＝`supabase/migrations/20261022140000_review_reply_edit_delete.sql`、ブラウザの書き込み権と INSERT ポリシーの撤回＝`20261022140100_review_reply_close_browser_writes.sql`。本番は「1 本目を適用 → デプロイ → 2 本目を適用」の順で、同時に適用すると旧コードの投稿が壊れる窓ができる）RLS 有効かつ該当コマンドのポリシー不在＝常に拒否。UI が既にある機能を足すときは、読みだけでなく**そのコマンドのポリシーがあるか**を `src/lib/schema-fingerprint.expected.json` の `policy|<table>|` 行で確認する。
- 【🔴 SECURITY INVOKER のトリガが RLS のある表を UPDATE すると 0 行更新で無音停止する】`update_facility_rating()` は SECURITY INVOKER のまま `facility_profiles` を UPDATE していた。`facility_profiles` には SELECT ポリシーしか無いので、authenticated 文脈（＝管理画面から口コミを非表示にしたとき）に走ると **例外も出ずに 0 行更新**となり、平均点・件数が置いていかれた。service_role 経由（/api/review）では RLS を素通りするため発症せず、管理画面のときだけズレるので気づけない。集計トリガのように「呼び出し元の可視性に依存してはいけない」ものは SECURITY DEFINER ＋ `SET search_path` にする。
- 【🔴 RLS がかかった表の「0 件」をデータ消失と読まない】anon キーや非メンバーのログイン文脈で数えた件数は、RLS が行を隠していれば必ず 0 になる。**同じ 0 でも表ごとに意味が違う**のが厄介で、実例が `treatment_*` 3表：`treatment_catalogs` は `treatment_catalogs_public_read`（`FOR SELECT USING (true)`）があるので anon の 0 は本当に 0 だが、`treatment_plans` / `treatment_records` は `..._facility_all`（`FOR ALL USING (EXISTS(facility_members … role IN ('owner','admin')))`）の 1 本だけで **SELECT 用の公開ポリシーが無い**ため、行があっても anon からは必ず 0 に見える。件数を根拠に議論する前に、**Supabase Dashboard の SQL Editor（postgres 権限＝RLS 素通し）で数え直す**こと。手順は `scripts/diagnose-treatment-tables.sql` にある。なお `facility_profiles` を 1 行削除すると `ON DELETE CASCADE` で 56 表が連鎖削除される（`treatment_*` 3表を含む）ので、件数が本当に減っていた場合はまず施設が消えていないかを見る。
- 【🔴 `audit_logs.record_id` は TEXT・各表の `id` は UUID。素で `=` すると本番で 42883 になる】`record_id` はどの表の id でも入る汎用列なので TEXT。`a.record_id = m.id` と書くと `ERROR: 42883 operator does not exist: text = uuid` で落ちる（2026年8月11日に本番の SQL Editor で実際に踏んだ）。`database.types.ts` はどちらも `string` として出すため型検査では防げない。必ず `a.record_id = m.id::text` と揃える。`src/__tests__/diagnostic-sql-columns.test.ts` が診断 SQL のキャスト漏れを CI で止める。
- 【🔴 調査 SQL の検証スタブは必ず実型で作る。全列 text のスタブは型不一致を原理的に見逃す】上の 42883 を流出させた直接原因がこれ。検証用の使い捨て DB を「全列 text」で作っていたため、`text = uuid` が発生しようがなく「実行検証済み」と誤って報告した。型の正は `src/lib/schema-fingerprint.expected.json`（migration 群から機械生成）だけなので、スタブは `node scripts/gen-stub-schema.mjs <table>…` で生成する（postgis 型だけは拡張なしでも通るよう text に落とし、その旨を注記する）。`src/__tests__/stub-schema-types.test.ts` が、事故そのものの列ペア（`record_id`=text / `id`=uuid）で生成器を固定している。
- 【本番を調べる SQL は `scripts/diagnose-*.sql` に置き、列の実在を CI で検査する】接続可否は環境に依存する。現在の権限と安全条件を確認し、許可された読み取り手段を使う。`-- @check <table>.<column>` 行を書いておくと `src/__tests__/diagnostic-sql-columns.test.ts` が `schema-snapshot.json` と突合し、存在しない列・宣言漏れ（本文に足したのに `@check` を書き忘れた枝）・`STOCK_IMAGE_DOMAINS` との列挙ズレを CI で落とす。
- 【🔴 `facility_card_view` には「テーブルには在るが view には無い列」がある。参照すると PostgREST 400 → error 握り潰しで無音全滅する】かつて `nearest_station` が view 非射影のままキーワード検索の `.or()` から参照され、**例外もログも出ないままキーワード検索が常に0件**になっていた（migration `20260722000002` で射影して解消）。✅ **2026年8月20日訂正**: `<Database>` 型は各 Supabase クライアントへ**配線済み**（`supabase-server.ts` / `supabase-server-auth.ts` / `supabase-browser.ts` が `src/types/database-overrides.ts` の `Database` を渡している）。`facility_card_view` も型に載っているため、**view に無い列の参照は `tsc` が検知する**。以前ここに書かれていた「配線されていないので tsc では防げない」は現状と合っていない。ただし型は本番 introspection の生成物なので、**型を再生成する前に**view へ列を足す作業をすると型が追いつかない。view に列を足す前に `src/lib/schema-snapshot.json` の `facility_card_view` を見ること。`src/__tests__/card-view-columns.test.ts` が select 列・`ilike` 対象列・並び替え列を実在列と突合して CI で止める。
- 【存在しないテーブル名・列名を参照して無音停止する事故が繰り返し発生している】（例：`menus`→正しくは`facility_menus`、`reviews`→正しくは`facility_reviews`、`facility_menus.is_active`のように元々存在しない列）。✅ **2026年8月20日訂正**: `<Database>` 型は配線済みで、**存在しない列の参照は `tsc` が検知する**（`.update({不明な列})` は TS2353、`.select('不明な列')` の結果参照は TS2339）。以前ここに書かれていた「型付けされていないため検知できない」は現状と合っていない。🔴 **ただし型の更新順序を間違えると詰まる**: 新しい列を使うコードを先に書くと `tsc` が落ちるので、**migration →`src/types/database.types.ts` →`node scripts/gen-schema-snapshot.mjs` →`scripts/gen-schema-fingerprint.sh` →コード** の順で進めること。`database.types.ts` の完全な再生成には `supabase login` が要るが、**列の追記だけなら手で書ける**（`gen-schema-snapshot.mjs` は types を読むだけで DB へ接続しない）。新しいテーブル／列を参照する前に必ず `src/lib/schema-snapshot.json`（実在テーブル／列の正）で実在を確認する。`schema-drift-check` cron は事後検知であり事前予防にはならない。

## 店舗ログインの仕様（繰り返し問われる）
- `auth.users` に「客／店舗」を区別するフィールドは無い。全員ただの Supabase 認証アカウント。
- 「店舗」＝`facility_members` に `role=owner`/`admin` の行があるかだけで決まる（`src/app/admin/layout.tsx`）。
- ログイン（`/auth/login`・Google・callback）で戻り先の指定が無いときは `/auth/landing` が判定し、owner/admin の所属があれば `/admin`、無ければ `/mypage` へ送る（`src/lib/post-login-landing.ts`・2026年10月23日）。`/mypage` の先頭にも所属店舗の「管理画面を開く」カードが出る。
- 店舗化フロー：`/register`（掲載申込）→ `/auth/signup?redirect=/admin/onboarding&...`（店舗アカウント作成・申込と同じメールアドレス）→ `/admin/onboarding` が `/api/facility/setup` を呼び `facility_profiles`(draft)＋`facility_members`(owner) を作成。申込を開いたタブの情報が無いとき（確認メールを別タブで開いた等）は `/register/recover` へ自動で案内し、確認済みメールで申込を選び直す。
- 公開（無料掲載）の条件：店舗名・所在地・曜日別の営業時間の保存（`confirmed_booking_hours`）。ネット予約はさらに公開メニュー・写真1枚以上・営業時間内に勤務のある在籍スタッフ（`facility_booking_ready`）。単一ソースは `src/lib/facility-publish-gate.ts` と同名の SQL 関数。

## worktree 運用の罠（PR#397・2026年7月の事故）

checkout間で `node_modules` を共有しない。過去に共有した場合、worktree内のplugin変更が親checkoutへ作用し、別版でのlintやリンク切れを招いた。各checkoutの依存とplugin実体を確認して検証する。

`scripts/ensure-eslint-plugin-link.mjs` は `prelint`・`pretest`・`postinstall` から起動する。解決可能なpluginリンクには手を加えず、宙吊りの場合は修復を試みる。リンクがなくリポジトリ内にplugin実体がある場合は作成を試みる。エラーを捕捉して終了するため、実行成功だけでリンクの正しさを証明しない。

旧共有リンクやworktreeを扱う前に対象・所有者・参照先を確認し、別作業の依存を無断で変更しない。worktreeを一律に強制削除しない。マージ条件は現行の共通指示・保護設定・CIを確認する。

## 開発コマンド（`package.json` scripts）
```bash
npm run dev                 # 開発サーバー
npm run build               # ビルド
npm run lint                # ESLint
npm test                    # Jest
npm run test:coverage:ci    # CIのcoverageコマンド（CI全体ではない）
npm run test:e2e            # Playwright E2E
npm run test:contract       # Contract（drift gate・jest.config.contract.js）
npm run test:e2e:security   # E2E のうち security.spec.ts のみ
npm run test:e2e:perf       # E2E のうち performance.spec.ts のみ
npm run test:e2e:a11y       # E2E のうち accessibility.spec.ts のみ
npm run test:load           # k6 負荷（search-load）
npm run test:load:soak      # k6 soak
npm run test:load:booking   # k6 同時予約
npm run test:all            # test:ci → test:e2e
```

`prelint` / `pretest` / `postinstall` に `node scripts/ensure-eslint-plugin-link.mjs` が配線されている。
`npm run lint` と `npm test` の前、およびインストールの後に実行される。`test:ci` など別名のスクリプトには `pretest` は自動適用されない。リンクの修復可否・実体確認は上記「worktree 運用の罠」を参照する。

## テスト品質スタック（記録と検査基準）

以下の成功表示・件数は記録時点の証拠であり、現在のcheckoutやCIの合格を意味しない。現行の検査条件は各設定・workflowを確認する。

| レベル | 内容 | 状態 | 備考 |
|--------|------|------|------|
| L1 | ESLint / tsc | ✅ | エラー 0 |
| L2 | Jest ユニットテスト | ✅ | 件数は書かない（増減で腐るため）。実数は `npm run test:coverage:ci` の出力で取る |
| L3 | Jest ブランチカバレッジ 100% | ✅ | branches 100% を `jest.config.js` の `coverageThreshold` が CI で強制。実数は `npm run test:coverage:ci` の出力で取る |
| L4 | Stryker ミューテーション | ✅ | agent1 4ソース（i18n / seo-constants / seo-snippets / json-ld）Survived=0 を Stryker 公式実行で確定（2026-05-31）。高負荷下のOOM kill回避のため8分割並列＋順次リトライで完走。seo-snippets.ts の生存1体（`.slice(0,180)` 削除）は到達不能な防御コードに起因する等価変異だったため、180字上限を純粋関数 `truncateText`＋定数 `INTRO_MAX_LENGTH` に抽出し境界テストで kill 可能化（症状抑止ではなく予防的根本解決）。変更範囲 Stryker 再実行で Mutation score 100.00 確認。stryker.config.mjs の mutate は純粋10モジュール（上記4＋constants/safe/image-utils/jobs/validations/validations-booking/validations-auth）を break:100 で列挙済み（ただし上記4以外は未検証＝下記）。**【2026-06-10 恒久対策＋validations.ts 実測完了】**: 過去の「validations.ts 100%確定」誤報告の**根本原因を事実で確定**＝Stryker の TS チェッカーが `tsconfig.json`（`include` に `.next/types/**/*.ts` を含む）経由で **stale な Next.js 生成ルート型（main 不在ルートを参照し TS2307 大量発生）を読み込みクラッシュ**し、ミューテーション実測前に異常終了していた（`.next/types/app/admin/salon-board/page.ts` 等で再現確認済み）。**恒久的根本解決**: Stryker 専用 `tsconfig.stryker.json`（`.next` を一切 include しない・`incremental:false` で本体ビルドキャッシュ非汚染）を新設し、`stryker.config.mjs` の `tsconfigFile` をこれに切替。`.next` の状態・ブランチに依存せず**再現性100%**で TS チェック成立（tsc 実測：`.next/types` エラー 0・全エラー 0）。本体 `tsconfig.json` は無変更＝build/dev/通常 tsc に**副作用ゼロ**（症状ブロック＝手動 `.next` 再生成ではなく構造的予防）。この対策下で **`validations.ts`（124 mutant）の Stryker 本実行を完走**: **Mutation score 100.00%・Survived=0**（Killed 52／Timeout 5／NoCoverage 0／Ignored 66=静的変異 `ignoreStatic`／CompileError 1=TS が拒否＝分母外、所要 36分48秒、concurrency 1）。ログ集計表と `reports/mutation/mutation.json` の独立再計算が一致＝exit code でなく実データで確定。**【2026-06-10 全10モジュール実測完了】**: 上記恒久対策下で `stryker.config.mjs` の mutate 対象**全10モジュールを1ファイルずつ非並行で実測完走し、全て Survived=0（Mutation score 100.00%）を実データ確定**（各モジュールごとにログ集計表と mutation.json を独立再計算して照合・exit code 非依存）。内訳: validations(Killed52/TO5)・constants(Killed11)・safe(Killed13/TO5)・image-utils(Killed7/TO15)・jobs(Killed32/TO6)・validations-booking(Killed35/TO2)・validations-auth(Killed3)＝本日実測、i18n/seo-constants/seo-snippets＝2026-05-31実測（json-ld は 2026-05-30 実測・mutate 列挙外で別途確定）。constants.ts では生存3変異を性質別に恒久対処（URL正規化の境界テスト追加で実 kill／冗長デフォルトを1箇所集約し実 kill 化／dayLabels の静的データ定数 ObjectLiteral は kill 不能な等価変異として既存 disable と一貫させ除外・神原さん承認済み）。他9モジュールは無修正で 100%。**【2026-06-11 時間切れマスク恒久対策＋全10モジュール再現性確認完了】**: 神原さんの「本当に言い切れるか」の再検証要求で全モジュールを再実行したところ、**image-utils の初回「100%」が偽陽性**だったと判明。Stryker は Timeout も kill 扱いにするため、jest プロセス起動オーバーヘッド（高負荷時 ~40秒〜）が旧 `timeoutMS:30000` を超えると本来 Survived の変異まで時間切れ＝kill に誤計上され、**真の取りこぼしがマスクされる**（image-utils 初回 Timeout15 に Survived2 が埋もれていた）。**根本原因＝timeoutMS が jest 起動コストに対し低すぎ**。対象は全て純粋関数（ループ無し＝無限ループ変異が原理上発生せず、時間切れは 100% jest 起動由来の偽陽性）。**恒久対策＝timeoutMS を 30000→120000→300000 に引き上げ**（高負荷の連続実行で 120000 でもスパイクが超えたため 300000 で確定）。image-utils の実テストギャップ2件（width/quality 未指定で `=undefined` 付与）はテスト追加で実 kill（PR#94）。**timeoutMS300 下で全10モジュールを1本ずつ再実行し、全て Survived=0 かつ Timeout=0（非ループの偽時間切れ皆無）を実データ確定**: image-utils K22／jobs K38／validations-booking K37／validations-auth K3／i18n K7／seo-constants K2／constants K11／safe K18／validations K57／seo-snippets K55（各 Timeout0・Survived0）。**【2026-06-16 validations-booking 再実測（PR#158 `.refine(isValidIsoDate)` 追加後）】**: PR#158 で `validations-booking.ts` に `booking_date` 実在日検証 `.refine` を1行追加したため、Survived=0 を実データで再確認。timeoutMS300・concurrency 1・tsconfigFile=tsconfig.stryker.json 下で Stryker 本実行を完走（87 mutant）: **Mutation score 100.00・Survived=0・Timeout=0・NoCoverage=0**（Killed 37／CompileError 2=TS が型レベルで拒否＝分母外／Ignored 48=`ignoreStatic` 静的変異、所要 41分16秒）。ログ集計表と `reports/mutation/mutation.json` の独立再計算（node で status 集計）が一致＝exit code 非依存で実データ確定。2027-02-30 等の実在しない暦日を弾く回帰テストが新規 `.refine` 由来の変異を全 kill。**L4 完遂＝全対象モジュールでテストが全変異を捕捉（取りこぼし0）を、時間切れマスクのない信頼できる実データで確定。** |
| L5 | fast-check プロパティベース | ✅ | 26テスト＋safeJsonLd プロパティ7件、バグ3件修正 2026-05-29／json-ld 追加 2026-05-30 |
| L6 | npm audit / 認証テスト | ✅ | critical=0・high=0、認証バイパステスト 21件（HMAC検証・middleware） 2026-05-29 達成 |
| L7 | 構造化ログ + Slack + 外形監視 | ✅ | 2026-05-25 達成（A〜D 全基準）。外形監視の実体は Render の `carelink-health-check`（`scripts/health-check.mjs`・5分毎）。GitHub の `health-monitor.yml` は無効化済みなので数に入れない |

## スキーマドリフト監視（2026年8月2日 全面刷新・手管理スナップショット廃止）

**期待スキーマを人が持たない。** `supabase/migrations/*.sql` を使い捨て Postgres に
全適用した結果（shadow）を期待値とし、本番と全面突合する。

| | 旧方式（廃止） | 新方式 |
|---|---|---|
| 期待値 | `schema-constraints-snapshot.json`（**人が手管理**） | migration から毎回導出（`scripts/gen-schema-fingerprint.sh`） |
| 見る範囲 | テーブル存在・列**名**・PK/UNIQUE | 列(型/NOT NULL/DEFAULT)・**全制約**・**インデックス(部分ユニーク含む)**・**RLS ポリシー**・トリガ・関数・enum・GRANT |
| 実測項目数 | — | migration を足すたび増えるので数字は書かない。`node -e "console.log(require('./src/lib/schema-fingerprint.expected.json').length)"` で取る |

🔴 **廃止した理由（実測）**: migration `20260722000005` が `UNIQUE(facility_id,is_active)` を
**意図的に** DROP した（「非アクティブも施設あたり1件まで」という意図しない制約を、
`uq_intake_active_per_facility`（部分ユニークインデックス）へ置換）のに JSON だけ取り残され、
**毎日「制約欠落1」を誤報し続けていた**。しかも置換先の部分ユニークインデックスは
`pg_constraint` に行を作らないため、旧方式では**構造的に検知不能**だった。
さらに RLS ポリシー（`policy|` で始まる行＝施設間データ分離の実体）が **1 本も監視されていなかった**。
種別ごとの内訳は `node -e "const d=require('./src/lib/schema-fingerprint.expected.json');const k={};for(const l of d)k[String(l).split('|')[0]]=(k[String(l).split('|')[0]]||0)+1;console.log(k)"` で取る。

### 構成
- `supabase/shadow/00_bootstrap.sql` — Supabase 互換の最小 bootstrap（**本番には絶対に適用しない**）
- `scripts/schema-fingerprint.sql` — introspection 本体（唯一の真実源）
- `supabase/migrations/*_schema_fingerprint_rpc.sql` — 上記の**機械転記**。本番側 RPC
- `scripts/gen-schema-fingerprint.sh [--check]` — 期待値の生成／陳腐化検査
- `src/lib/schema-fingerprint.expected.json` — **生成物。手で編集しない**
- `.github/workflows/schema-fingerprint.yml` — CI で `--check`（再生成忘れを止める）

### 触るときの鉄則
1. 🔴 **フィンガープリントは必ず RPC 経由で取る。** `scripts/schema-fingerprint.sql` を
   psql で直実行すると `search_path` に public があるため `pg_get_constraintdef` /
   `format_type` が名前を修飾せず、`SET search_path=''` の本番 RPC と食い違う。
   **全 FK と全 geography 列が差分になる**（実測で踏んだ）。
2. 🔴 **shadow と本番の PostgreSQL メジャーバージョンを揃える。** `pg_get_*` の整形は
   バージョン間で変わり得るため、揃えないと「差分ではない差分」が出て誤報になる。
   これは注意書きではなく**機械強制**されている — フィンガープリントに
   `meta|server_version_major|<n>` 行が含まれ、食い違うと `diffFingerprint` が
   `versionMismatch` を返して**差分を 1 件も主張せず**、cron が 1 件だけ警報する
   （整形差の数百件を「ドリフト」として報告しない）。
   **【実測 2026年8月3日】この危険は仮説ではない。** 同一 migration 群を PG16 と PG17 の
   shadow に全適用して突合したところ、**スキーマは 1 箇所も違わないのに 290 行が差分**に
   なった（PostgreSQL 17 で権限 `MAINTAIN` が追加され、`GRANT ALL` の展開が
   `DELETE,INSERT,REFERENCES,…` → `DELETE,INSERT,MAINTAIN,REFERENCES,…` に変わるため）。
   ガードが無ければ「290 件のドリフト」という存在しない事故を毎日報告していた。
   ⚠️ **マイナー(パッチ)は比較対象に入れない。** 最初 `server_version_num` を丸ごと
   入れていたが、Supabase は本番のマイナーを随時上げ、CI の postgis イメージのタグも
   パッチを固定していないため、**スキーマが 1 文字も変わらなくても必ずいつか鳴る**
   誤報の確定装置だった（2026年8月3日に修正）。整形が変わり得るのはメジャー間で、
   万一マイナーで変わっても整形が変わった行そのものが差分に出る。
   ✅ **実測確定（2026年8月3日）: 本番は `server_version_num=170006`（PostgreSQL 17）**。
   接続先ガードを通過した後の同一実行で得た値なので CareLink 本番のものと確定している。
   CI の `postgis/postgis:17-3.5` はこの実測と一致する。将来メジャーが上がったら
   上記 `versionMismatch` の通知に本番の実測値が入るので、それを見て CI を直す。
   期待値を手元で再生成するときも CI と同じメジャーを使うこと
   （用意できない場合は CI を失敗させ、成果物 `schema-fingerprint-expected`
   または CI ログの `BEGIN schema-fingerprint.expected.json` 以降をコミットする）。
3. 🔴 **拡張が所有するオブジェクトは除外する**（postgis のバージョン差が誤報になる）。
4. 🔴 **0 件同士の一致を緑と読み替えない。** `diffFingerprint` は 500 項目未満を
   `vacuous=true` として扱い、cron は「走査が空振り」として警報する。
5. 🔴 **接続先プロジェクトを必ず確認してから実行する。** 本番 project ref は
   `xzafxiupbflvgbarrihe`（URL: `supabase.com/dashboard/project/xzafxiupbflvgbarrihe`）。
   2026年8月2日、指示に project を書かなかったため **soel(`lsrbeugmqqqklywmvjjs`) で
   実行され**、soel のスキーマを CareLink の期待値と突合して
   「RLS が 90 本欠落」という**存在しない事故を報告しかけた**。
   数字が大きくズレたら、まず「同じ DB を見ているか」を疑うこと。
   ✅ **この形は cron/CLI の自動経路では塞いである**（`src/lib/schema-drift.ts`）。
   期待側と実測側の重なりが `SAME_DATABASE_MIN_OVERLAP = 0.5`（50%）を割ったら、
   差分を数える**前に** `differentDatabase` として返す。CLI 側は `scripts/schema-diff.mjs` の
   `comparabilityProblem` が同じ判定を持つ（項目 9 参照）。
   ⚠️ ただし**手で SQL Editor を叩くときは依然として無防備**（同じ誤接続の事故が複数回起きている）。
   調査クエリには必ず `(to_regclass('public.facility_profiles') IS NOT NULL) AS is_carelink` を
   SELECT に埋め込み、結果に接続先を残すこと。migration 側は
   `20260803000001_restore_missing_triggers.sql` 冒頭の `DO $guard$` が
   `public.facility_profiles` の不在で例外を投げる形を持つ（誤った DB へ適用しても何も作らない）。
   同じ守り方（適用前に `to_regclass` で接続先を確認して落とす）は新しい migration にも踏襲すること。
6. 🔴 **bootstrap は Supabase の既定権限も再現する。** Supabase は
   `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated,
   service_role` を持つため、public の全テーブルに 3 ロール分の GRANT が自動で付く。
   再現しないと **全テーブルの grant 行が差分**になる（実測: 再現前 16 行 → 再現後 290 行）。
   `ALTER DEFAULT PRIVILEGES` は後続に作られるものにだけ効くので、**migration より前**に置く。
7. 除外（`scripts/schema-drift-allow.txt`）は **理由必須**。理由が空の行は無効。
   除外してよいのは「Supabase が管理していて migration に現れないもの」だけ。
8. migration を足したら `scripts/gen-schema-fingerprint.sh` を実行して結果をコミットする
   （忘れると CI が赤くなる＝手で同期する余地を残さない）。
9. 🔴 **差分エンジンは 2 本ある。安全側の挙動を片方だけ直さない。**
   `src/lib/schema-drift.ts` の `diffFingerprint`（cron が使う本番経路）と
   `scripts/schema-diff.mjs` の `comparabilityProblem`（人が手で叩く調査用 CLI）。
   障害調査で CLI を叩いた人が cron と違う結論（＝存在しないドリフト）に至る状態そのものが
   欠陥なので、しきい値・判定順序（空振り → 別 DB → メジャーバージョン）の一致を
   `src/lib/__tests__/schema-diff-allow.test.ts` が機械で強制する。
   同テストは CLI を **実際にプロセス起動して**配線も確かめる（関数が在るだけで
   `main()` から呼ばれていない状態を緑にしないため）。負の対照つき。
10. ⚠️ **`scripts/schema-fingerprint.sql` はコメント 1 文字の変更でも本番 RPC の再適用が要る。**
   フィンガープリントは自分自身の関数を `body_md5`（`prosrc` の md5）で見ているため。
   これは不便ではなく正しい: 本番の RPC 本文がリポジトリとズレていれば
   **両側で違う SQL を実行している**＝突合が無意味なので、必ず赤くならなければいけない。
   手順は「SQL を編集 → 期待値を再生成 → 本番へ migration を再適用」の 3 点セット。
   本番側の実体は RPC `public.get_schema_fingerprint()`（cron がこれを呼ぶ）。
   **本番にこの RPC が無ければ突合は一度も成立しない**ので、初回導入時は本番への適用が必須。
11. 🔴 **タイムスタンプ接頭辞の無い migration に関数定義を置かない。**
   シェルの glob も `supabase start` も**辞書順**で適用するため、接頭辞の無いファイル
   （`combined_phase2_to_6.sql`）は必ず `2026*` の**後**に走る。そこに
   `CREATE OR REPLACE FUNCTION` があると、後続 migration の改良を毎回無条件で巻き戻す。
   実際に `get_available_slots` と `handle_new_user` がこの形で複数本の改良を
   fresh-apply のたびに失っていた。**実害は「新環境が古くなる」だけではない** —
   CI は `supabase start` で fresh-apply した DB に E2E を回すため、
   古い定義（営業時間ガードやバッファの無い版）を検証し続けていた
   （＝乖離を捕まえるためのゲートが本番と別物を検証していた）。
   ⚠️ ファイル名を時系列に直す案は**不可**。実際に改名して試したところ
   `ERROR: relation "facility_reviews" does not exist` で落ちた＝最後に走る必要がある。
   真の予防は「最後に走るファイルへ関数定義を**置けなくする**」で、
   `src/lib/__tests__/migration-last-file-guard.test.ts` が機械強制する（空振り下限あり）。
   1 本ずつ気づいて消す運用は発火源の列挙で、次に足される定義を守らない。

### 🔴 差分を調べるときの手順（この順で。逆をやると必ず間違える）

1. **接続先の識別子を結果に埋め込む。** 上記「触るときの鉄則」項目5の `is_carelink` を
   SELECT に入れる。入れ忘れて別プロジェクトの結果を CareLink のものとして読む事故が
   複数回起きている
2. **件数差から内訳を語らない。** 「同じオブジェクトの定義違い」は extra と missing に
   1 件ずつ出るため、**単純な件数差では相殺されて見えなくなる**。件数の一致・不一致だけで
   内訳を推測しないこと
3. 種別（`kind|target|detail` の `kind`）ごとの md5 → (種別, テーブル) ごとの md5 → 該当行、
   と**絞り込んでから**中身を見る（`scripts/schema-fingerprint.sql` の出力形式）
4. 関数の `body_md5` 相違は**コメントや改行だけのことがある**。
   `md5(regexp_replace(regexp_replace(prosrc,'--[^\n]*','','g'),'\s+',' ','g'))`
   で比較すれば装飾差とロジック差を機械的に分けられる

### スキーマ差分の記録（2026年8月4日時点・実測）

初回突合で検出した差分の処理状況。**警報が鳴ったらまずここを見る**。

| 検出内容 | 件数 | 状態 |
|---|---|---|
| 既知の本番専用テーブル7本に由来 | 143 | ✅ `known-prod-only.json` で除外済み |
| 本番に無かったトリガ2本 | 2 | ✅ 本番へ適用して復旧（`20260803000001`） |
| migration 側の旧オーバーロード2本 | 2 | ✅ 撤去（`20260804000001`・本番は no-op） |
| **本番にだけ在ると思われていた関数11本** | **11** | ✅ **解決済み（2026-08-11・本番に不在と確定）** |

✅ **解決済みの 11 本**（2026年8月11日、CONFIRMED CareLink 本番 DB（ref: `xzafxiupbflvgbarrihe`）
   への直接確認で `functions_present: []` ＝**11 本とも本番に実在しない**ことを確定した）:

```
booking_status_occupies, create_admin_booking_atomic, create_blog_author_atomic,
get_facility_customers, get_user_points_balance, hpb_menu_durations_touch_updated_at,
reorder_coupons, reorder_facility_menus, reorder_facility_photos,
set_review_pickup_atomic, update_admin_booking_atomic
```

**結論**: 2026年8月3日時点で「本番にだけ在る」としていた前提が誤りだった。実際には**既に本番から削除済み**（いつ・誰が消したかは不明）で、残っていたのは repo 側の古い記載（本節および `src/lib/schema-fingerprint.expected.json` 等）だけだった。migration にも定義が無い（＝そもそも migration-less な残存だった）。DROP・台帳登録・migration 取り込みのいずれも不要。もし今後これらの名前で `driftExtra` が再び鳴ったら、それは「本番へ何者かが再作成した」新規事象であり、本節の解決済み扱いを再度見直すこと。

⚠️ **追記（2026年11月）**: このうち `get_user_points_balance` は、その後 migration `20261011051400_user_points_balance_read.sql` で**新たに定義し直され**、`src/lib/points-balance.ts` が RPC として呼んでいる。上の「本番に不在」は 2026年8月11日時点の記録であり、現在この関数は migration 管理下で存在するのが正しい状態。

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

### Vercelの固定Node.jsランタイム

⚠️ 2026年11月11日以降、本番はこの経路では配信していない（Cloudflare Workers へ移行）。Vercel を片付けるまでの戻し先・Preview 用として残している。

`Dockerfile.vercel` はビルド・配信とも公式Node.js 24.22.1のdigestに固定し、standaloneを非root・PORT3000で実行する。CIと同じ `npm run build`（Webpack）を維持する。Vercel Container Runtimeのbuild ARG引き渡し不具合を回避するため、ビルド段だけ同一プロジェクトの `node24-public-config` イメージをdigest固定で使う。このベースにはNode本体と既存のブラウザ向け公開設定だけが入り、アプリコード・service-role・メール・決済・通知等の秘密値は入れない。アプリのソースは毎回COPYして再ビルドするため、Gitのコード更新が古いイメージで配信される構成ではない。

公開設定を変更するときは、対象を `vercel project inspect carelink --scope jimuin --non-interactive` で確認し、Dockerを同プロジェクトのVCRへログインさせたうえで、`vercel env run -e production --project carelink --scope jimuin -- node scripts/build-runtime-config-base.mjs vcr.vercel.com/jimuin/carelink/node24-public-config:<新しい版>` を実行する。出力されたimmutable digestをDockerfileのビルド段へ反映し、再検証・再デプロイする。ヘルパーは公開設定の許可リストとanon/publishable鍵の検査を行い、値をログへ出さない。`node --test scripts/build-runtime-config-base.test.mjs` で秘密値の除外・権限の強い鍵の拒否・送信先制限を確認する。Dockerのローカル検証では `BUILD_SUPABASE_URL` / `BUILD_SUPABASE_ANON_KEY` に使い捨てDBの公開設定だけを渡せる。サーバー秘密値は既存のVercel実行時設定を使う。

### 運営メール画面（2026-10-26）

- `/admin/mail`：問い合わせフォームの受信、運営の新規作成・返信・下書き・送信済み・予約・取り消し。全受信メールを取り込むIMAP受信箱ではない。
- `GET /api/admin/mail`：運営専用の一覧・下書き・元問い合わせの読取。`POST /api/admin/mail`：`save` / `send` / `refresh` / `cancel`。既存 `withRoute`、CSRF、最新の運営権限、監査を使用する。
- DB `platform_mail`：直接書込は禁止。`manage_platform_mail_atomic` は service-role にのみ実行を許可し、呼出ごとに現在の `profiles.is_platform_admin` をロック・確認する。下書きはrevision一致時のみ保存する。業務上の競合は`PT409`を返し、PostgRESTの自動transaction再試行を誘発する`40001`を使わない。送信予約時に本文・宛先・送信元・日時を固定する。`guard_platform_mail_inquiry_overlap` は旧問い合わせ返信と同じcontact行をロックし、結果不明・送信待ちの二重返信を防ぐ。
- Fromは `CareLink <support@carelink-jp.com>`、Reply-Toは `support@carelink-jp.com` に固定。既存の `RESEND_API_KEY` をサーバーのみで使用。新たな環境変数・cron・依存なし。日本時間の予約は1分後〜30日以内、Resend標準の単発送信予約を使う。
- 不明な送信結果はpendingのまま内容を固定する。同じ操作UUIDを冪等キーにして23時間以内だけ再確認できる。以後は再送信せず配信記録を照合する。予約取り消しは実際のResend受付結果を確認し、送信済みのメールは取り消さない。
- `20261025143701_platform_mail_console.sql` を使い捨てDBで検証後、本番へ適用してからアプリを配信する。元データを削除しない。外部API受付は受信者への配信完了とは区別する。実顧客への送信・予約は利用者の指示を必要とする。

## 作業フォルダの置き場所（2026年11月13日 神原さん指示）

CareLink の作業用コピー・検証用 clone・引き継ぎメモ・ログ等は、必ずこのリポジトリの中（`work/` または `.claude/worktrees/`）に作る。`~/Projects/` 直下など外に `carelink-*` フォルダやファイルを作らない。worktree を作るときは `git worktree add work/<名前> ...` とする。
