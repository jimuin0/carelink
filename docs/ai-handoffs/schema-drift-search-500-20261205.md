# 2026-12-05 schema-drift 誤報・/search 500 の恒久対応

## Claude経由のCodex判定（2026-12-05 23:09 JST・初回）

```
**独立検査の判定は不合格です。** `/search` の例外通知で、検索語が Slack 本文に残る経路を確認しました。

- **判定対象 SHA** `202e531aae96acfc8a17221c70fb796278caa51b`
- **比較元** `origin/main`（`be937ba8fb52044b59733bae68568b6178a94ff8`）
- **確認範囲** shadow の migration 選別・PostGIS の配置・期待フィンガープリント、`/search` のエラーログと Slack 通知経路、関連 Jest と `alert.ts` の分岐カバレッジ

### 指摘

| ID | 重要度 | 箇所・根拠 |
|---|---|---|
| CL-01 | 高 | **検索語が Slack の `route` に残ります。** Next.js は `req.url` を `request.path` として渡し、CareLink はその値を Slack 本文に載せます。例えば `?q=SAMPLEPATIENT` を含む検索 URL で DB エラーが起きると、既存の伏せ字処理では検索語が残ります。クエリ文字列を除去するか、フレームワークが渡すルート定義を通知に使い、検索語が本文に含まれないことをテストしてください。 [instrumentation.ts](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/src/instrumentation.ts:63) · [alert.ts](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/src/lib/alert.ts:134) |
| CL-02 | 中 | **共通アラートが、例外メッセージの由来を文字の形だけで判定しています。** 例えば `Error('SAMPLEPATIENT')` は固定定数として扱われ、そのまま Slack 本文に入ります。`code`・`digest`・`name` にも任意の英数字を通す経路があります。`SEARCH_RESULTS_UNAVAILABLE` のような固定ラベルは明示的に許可し、DB コードは検索処理で取得した値から必要な形式だけを渡す構成にしてください。 [alert.ts](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/src/lib/alert.ts:60) · [alert.ts](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/src/lib/alert.ts:201) |
| CL-03 | 低 | **CLAUDE.md 鉄則11の適用順の説明が実装と食い違います。** 関数定義を置かないという既存ガードは維持されています。一方、本文は `combined_phase2_to_6.sql` が必ず最後に適用されると説明しており、今回の生成処理はこのファイルを除外します。Supabase CLI と旧 shadow の挙動を区別する記述が必要です。 [CLAUDE.md](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/CLAUDE.md:648) · [gen-schema-fingerprint.sh](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/scripts/gen-schema-fingerprint.sh:57) |

### 検証結果

- **スキーマ差分**。番号付きの 413 ファイルを対象にする選別は、現行ツリーで Supabase CLI の命名規則と整合します。除外されるのは `combined_phase2_to_6.sql` のみです。同ファイル内のテーブル・インデックス・トリガー・ポリシーの作成名は全て番号付き migration にもあり、`view_count` の追加も確認しました。期待値の差分は、対象の2ポリシーの削除と `facility_profiles.location` の型修飾の変更に限られます。実 DB での再生成と本番の適用履歴との照合は未実施です。 [Supabase CLI の migration 規則](https://supabase.com/docs/reference/cli/supabase-migration-list)
- **検索とカバレッジ**。返却された DB エラーからコードを取り出し、固定メッセージ付き例外へ引き継ぐ経路を確認しました。Jest はキャッシュのディスク書き込みだけを無効化して実行し、**6 スイート・86 テストが通過、`alert.ts` の分岐カバレッジは 100%** でした。全体のカバレッジゲートと本番での Slack 送達は未確認です。

作業ツリーは検査前後でクリーンでした。DB 試験、`initdb`、Docker、実 Slack 送信は未実施です。
tokens used
109,872
```

## 対応
- CL-01: alertCaughtError の route をパスのみに（クエリ・フラグメント除去）
- CL-02: 固定メッセージは明示の許可リスト、code は SQLSTATE/PGRSTnnn のみ、digest は数字のみ、name は標準例外名のみ
- CL-03: CLAUDE.md は AI 向け指示のため本作業では変更せず、本人へ変更案として報告

## Claude経由のCodex判定（2026-12-06 再検査・対象 900cc315）

```
**独立再検査の判定は不合格です。** CL-01 は解消しました。CL-02 は、共通アラートが任意の例外から `code` と `digest` を取り出し、文字列の形式だけで Slack への掲載を許す経路が残っています。

- **判定対象 SHA** `900cc315d70f388f666dc355ce8b98242bc7b985`
- **比較元** `origin/main`（`be937ba8fb52044b59733bae68568b6178a94ff8`）
- **確認範囲** CL-01・CL-02 の修正、検索ページと例外通知の回帰、スキーマ差分判定と cron ハンドラの回帰、shadow 生成差分の静的確認

| 指摘 | 再検査結果 |
|---|---|
| CL-01 | **解消。** `/search` の通知では `?` または `#` 以降が除去されます。検索語がモックの Slack 本文に含まれないことを確認しました。 [alert.ts](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/src/lib/alert.ts:212) |
| CL-02 | **未解消（中）。** メッセージと例外名には明示的な許可リストが入りました。一方、たとえば任意の例外に `code: 'ABCDE'` や `digest: '1234567890'` が付くと、その値は正規表現を通って通知本文に入ります。追加テストも任意の数値文字列を `digest` として掲載することを期待しています。検索処理など取得元を確認できる箇所から、通知用の診断情報を明示的に渡す構成が必要です。 [alert.ts](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/src/lib/alert.ts:59) · [alert.test.ts](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/src/lib/__tests__/alert.test.ts:318) |
| CL-03 | **本人判断に委ねた文書事項。** `CLAUDE.md` の記述差は残っています。今回の不合格理由は CL-02 です。 [引継ぎ記録](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/docs/ai-handoffs/schema-drift-search-500-20261205.md) |

Jest はディスクキャッシュへの保存を無効化して実行し、**6 スイート・127 テストが通過**しました。`alert.ts` の分岐カバレッジは **100%** です。全体 CI、実 DB でのフィンガープリント再生成、実 Slack 送信は未実施です。検査前後で HEAD は指定 SHA と一致し、作業ツリーはクリーンでした。
```

## 対応（CL-02 再）
- 汎用の code/digest 取り出しを廃止。取得元を確かめた DiagnosedError（固定ラベル＋SQLSTATE/PGRST のみ）だけを通知に載せる

## Claude経由のCodex判定（2026-12-06 再々検査・対象 bc78c214）

```
**総合判定は保留です。** CL-01・CL-02は、コードと関連Jestの範囲で解消を確認しました。スキーマ差分は静的に整合しています。PostgreSQL 17での再生成とコミット済みフィンガープリントの一致は未確認です。

- **判定対象** `bc78c2142774c0e18941d0e5416205813c2aabd3`（`fix/schema-drift-shadow-and-search-500`）
- **比較元** `origin/main`（`be937ba8fb52044b59733bae68568b6178a94ff8`）
- **CL-02 解消。** `/search` は `searchFacilities` が返したDBエラーから診断コードを渡します。Slack通知にコードを載せる経路は `DiagnosedError` に限定され、汎用例外の `code` や `digest` が従来の形式に合っていても通知に出ないことを確認しました。[検索ページ](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/src/app/search/page.tsx:87) · [通知処理](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/src/lib/alert.ts:219)
- **CL-01 解消を維持。** 通知のルートからクエリとフラグメントが除かれ、合成検索語がモックのSlack本文に出ないことを確認しました。検索失敗時のエラー処理と、正常に0件だった場合の表示も回帰テストを通過しました。
- **スキーマ差分。** 番号なしのまとめSQLを除外すると、番号付きマイグレーションで削除済みの2ポリシーが再作成されなくなります。`location` の型修飾を `extensions.geography` に変更した点も、shadowのPostGIS配置およびスタブ生成処理と整合しています。[生成スクリプト](/Users/kam/Projects/carelink/worktrees/drift-search-20261205/scripts/gen-schema-fingerprint.sh:50)
- **CL-03 本人判断。** AI指示ファイルの記述差は残っています。

Jestはキャッシュの書き込みを実行時に無効化し、**7スイート・139テストが通過**しました。`alert.ts` の分岐カバレッジは **100%（101/101）** です。検査前後でHEADは指定SHAと一致し、作業ツリーはクリーンでした。指定の制約に従い、実DBでの再生成、ブラウザ受入、実Slack送信、全体CIは未実施です。
```

## Claude の自己検証（bc78c214）
- PostgreSQL 17.5（postgis/postgis:17-3.5・amd64）の使い捨て DB で scripts/gen-schema-fingerprint.sh --check：fingerprint matches 3970 records / migration replay 413
- ローカルCI：lint・tsc・test:coverage:ci 921 suites / 19843 tests 合格、branches 100%（15658/15658）
