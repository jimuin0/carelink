# PR #1003 本番配信のビルドに NEXT_PUBLIC_LIFF_ID を渡す — 事後の Codex 検査

- 対象：PR #1003（マージ済み）。PR先頭 5383b47d143f112c855f1df9a32aaa1d9b1acc73、マージで生まれたSHA d338d43ab8029c1fdaf9798775a418d8b9f8cdaf、比較元 3dbcde61ea796e2cd6bebdd76ceb56f4ecb30c1c
- 経緯：マージ前に Codex 検査をしていなかったため、事後に検査した（2026-11-29）。
- Claude の補足確認：`git diff 5383b47 d338d43a` は差分なし（PR先頭とマージ結果のツリーが一致）。Codex が保留にした「ツリー照合」はこれで解消。
- 検査環境：d338d43a を固定した worktree、`codex exec --sandbox read-only`。

## Claude経由のCodex判定（2026-11-29）

## 判定：保留

PR #1003 のマージ結果 `d338d43ab8029c1fdaf9798775a418d8b9f8cdaf` を独立検査しました。比較元 `3dbcde61ea796e2cd6bebdd76ceb56f4ecb30c1c` との差分は、配信ワークフローの環境変数への1行追加のみです。確認済みの基準違反はありません。実ビルド成果物と画面表示の確認が残っています。

指定されたPR先頭SHA `5383b47d143f112c855f1df9a32aaa1d9b1acc73` はローカルにオブジェクトがなく、マージ結果とのツリー照合は保留です。実装は変更していません。

## 確認範囲

| 基準 | 結果 |
|---|---|
| 1. ビルドへの受け渡し | `Build and deploy` ステップの `env` から `deploy-production.mjs` → `npm run build:vinext` → `vite build` に届きます。vinext は `NEXT_PUBLIC_*` をブラウザ用コードへビルド時に埋め込みます。ソース上の経路を確認しました。 [配信ワークフロー](/Users/kam/Projects/carelink/work/codex-1003/wt/.github/workflows/deploy-cloudflare.yml:83) · [vinext公式資料](https://github.com/cloudflare/vinext/blob/main/docs/getting-started/migrating-from-opennext.mdx) |
| 2. 公開値と秘密値 | 追加行が参照するのはリポジトリ変数 `vars.NEXT_PUBLIC_LIFF_ID` です。LIFFアプリ識別子の公開設定で、LINEのトークンやチャネルシークレットを参照する変更はありません。 |
| 3. 未設定時 | 未設定・空文字・空白のみは配信ヘルパーで除外され、`isLineEnabled()` は `false` になります。マイページで既にLINE連携済みの利用者には、従来どおり連携状態を表示します。合成値を使い、未設定・空文字・空白のみ・有効値の4ケースと、ログインチャネルIDの有無による分岐を確認しました。 [表示判定](/Users/kam/Projects/carelink/work/codex-1003/wt/src/lib/line-availability.ts:28) |
| 4. 配信判定・秘密値照合・ロールバック | 配信対象の選定、Workerの秘密値名照合、配信後検証、失敗時のロールバックと対象SHAの記録に差分はありません。 |
| 5. 他のビルド経路 | 手動の `npm run deploy:cloudflare` は `gh variable list` から同じリポジトリ変数を読み、自動配信と同じ正規化処理を通ります。`ci.yml` は本番のLIFF IDを注入しないため、通常のCIビルドは未設定側を通ります。設定元の不整合は見つかりませんでしたが、本番相当の設定済みバンドルは通常CIの確認範囲外です。 [配信ヘルパー](/Users/kam/Projects/carelink/work/codex-1003/wt/tools/cloudflare/deploy-production.mjs:37) |

## 表示・動作への影響

- **店舗管理の設定 `/admin/settings`** に7日前・3日前のLINEリマインド行が出ます。利用には既存の `reminder_line` オプション条件が適用されます。
- **店舗管理の予約詳細 `/admin/bookings/[id]`** では、操作可能な予約の時間調整依頼にLINE送信ボタンが出ます。送信には有料オプション、来院者向けトークン、顧客のLINE連携が引き続き必要です。
- **マイページの設定・プロフィール** にLINE連携欄が出ます。連携・再連携ボタンには公開ログインチャネルIDも必要です。
- **ログイン・新規登録・LIFFの未連携画面** では、両方の公開IDが揃うとLINEログイン・登録・連携の導線が出ます。`/api/auth/line` の開始条件にも同じ判定が効きます。
- **LIFF内の予約一覧・ポイント・クーポン・キャンセル** では、設定されたIDで既存の `useLiff()` がSDKの初期化を試みます。管理画面のリッチメニュー作成ページは手入力のIDを使います。

## 指摘

確認済みの不具合はありません。`git diff --check` は通過しました。関連する既存テストは19件通過し、`build-local.test.mjs` の1件は読み取り専用環境で一時ディレクトリの作成が拒否され、検証対象の処理まで到達しませんでした。

## 未再現の懸念

- **LIFF-01／中・運用** — 店舗管理の予約詳細。期待値は、表示されたLINE送信導線を送信条件が揃った店舗で利用できることです。コード上、ボタンの表示はLIFF IDで有効になり、来院者向けトークンが未設定なら送信APIは `503` を返します。本番の設定状態と実画面は未確認です。 [ボタンの表示条件](/Users/kam/Projects/carelink/work/codex-1003/wt/src/components/admin/AdjustRequestButtons.tsx:113) · [送信APIの条件](/Users/kam/Projects/carelink/work/codex-1003/wt/src/app/api/admin/booking-adjust-request/route.ts:148)
- **LIFF-02／中・検証** — 配信後確認。期待値は、指定SHAの成果物とLINE導線を確認できることです。既存の配信後検証は稼働版と公開ページを確認しますが、LINE画面やSDK初期化は対象外です。この環境では依存関係がなく書き込みもできないため、実ビルドとブラウザ受入確認は未実施です。 [配信後検証](/Users/kam/Projects/carelink/work/codex-1003/wt/tools/cloudflare/verify-live.mjs:12)
