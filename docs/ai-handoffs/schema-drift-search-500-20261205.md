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
