> 新Mac・別アカウントでの再開は **[RESUME.md](RESUME.md)** から開始してください。

# CareLink

医療・福祉・美容 施設向けの予約管理・集客・採用を統合したマルチテナント SaaS（施設オーナーが予約枠・メニュー・スタッフ・クーポンを管理し、来院者が検索・予約・問診・口コミを行う）

## セットアップ

```bash
# 依存関係のインストール
npm install

# 環境変数の設定
cp .env.example .env.local
# .env.local にSupabaseのURL・キーを設定

# 開発サーバーの起動
npm run dev
```

http://localhost:3000 でアクセス

## ローカル DB・E2E（隔離した専用環境だけで動かす）

Mac では `supabase start`・`initdb`・`docker compose` などで試験用 DB を直接起動しない。PostgreSQL の共有メモリは Mac 全体で32枠しかなく、残骸が他の作業まで止めた事故があるため。
結合試験と E2E は共通の `db-test` が、CareLink 専用の仮想環境の中で実行する。

```bash
node scripts/ci-vm.mjs start                        # 専用VMを起動し、隔離条件を照合する
~/.agents/bin/db-test --carelink-vm stack-contract  # migration 全件の新規適用と契約試験
~/.agents/bin/db-test --carelink-vm stack-e2e       # 上に加えて E2E 全件
node scripts/ci-vm.mjs stop                         # 残りが無いことを確かめて停止する
```

終了コード 75 は「安全を確かめられないので保留」。構築・回収・異常時の手順は [docs/ci-vm.md](docs/ci-vm.md)。
GitHub Actions では使い捨ての Linux 実行環境で Supabase CLI 2.104.0 以上を使う（2.75.0 以下は migration の新規適用が `42601` で失敗する）。

## 技術スタック

- Next.js 16（App Router・16.3.0 以上を強制。実際の版は package-lock.json）
- TypeScript
- Tailwind CSS
- react-hook-form + zod
- Supabase（Postgres・Auth・Storage・RLS）

詳しい構成・運用上の注意は [CLAUDE.md](CLAUDE.md) を参照。

## ページ構成

| パス | 説明 |
|------|------|
| `/` | トップページ（来院者向け） |
| `/search` | 施設検索 |
| `/facility/[slug]` | 施設詳細・予約 |
| `/mypage` | 予約者マイページ（要ログイン） |
| `/register` | 店舗向けの掲載案内・申込（店舗向けの入口はここ 1 本。旧 `/salon` は 308 転送） |
| `/admin` | 施設オーナー管理画面（要ログイン・owner/admin のみ） |
| `/privacy` | プライバシーポリシー |
| `/terms` | 利用規約 |
| `/contact` | お問い合わせ |

## デプロイ

Vercelにインポートし、環境変数を設定してデプロイ。

## admin向け予定定義

`schedules.json` は `src/lib/cron-jobs.data.json` と `render.yaml` から生成する読み取り用の一覧です。
ジョブの追加・変更後は `node scripts/export-admin-schedules.mjs` を実行してください。
CIが `--check` で更新漏れを検知します。UTCからJSTへの変換では日付・曜日の繰り上がりも反映します。
このファイルは既存Cronの予定と実行先を表示するためのもので、新しいCronやメッセージ送信を作りません。
