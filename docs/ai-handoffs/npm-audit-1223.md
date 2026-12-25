# npm audit の high 7件（axios・es-toolkit・parse5）を依存の更新で解消する（受け渡し記録）

- リポジトリ：jimuin0/carelink　ブランチ：claude/npm-audit-1223（比較元 origin/main 74b6a9a0）
- 依頼（2026-12-23・別セッション経由）：2026-12-22 以降の公表で `npm audit --audit-level=moderate` が失敗し、CI の Security Audit が main を含む全 PR で赤になる見込みなので、依存を安全な版へ上げる。変えるのは `package.json` と `package-lock.json` だけ（ほかはこの記録2件）。
- 必須の試験：`node --test tools/cloudflare/*.test.mjs`

## 変更

| 依存 | 前 → 後 | 公表（影響範囲） | 使われる場所 |
|---|---|---|---|
| axios | 1.20.0 → 1.21.1 | GHSA-6746-99mh-37fc（1.7.6 以上 1.21.0 未満） | `@line/liff` → `@line/bot-sdk` 10.8.0 の任意の依存。LIFF が参照するのは型定義だけで、アプリの実行コードからは読まれない |
| es-toolkit | 1.45.1 → 1.54.0 | GHSA-mc5p-3gj7-h877（1.26.0 以上 1.53.1 未満） | `recharts` 3.10.1（管理画面のグラフ）。使うのは `get`・`sortBy` などで、問題の `template` は使っていない |
| parse5 | 7.3.0 → 8.1.1 | GHSA-wp8c-jm64-5g84（7.0.0 以上 8.1.1 未満） | `jest-environment-jsdom` → `jsdom` 26.1.0 と `@types/jsdom`。試験だけ |

- parse5 に伴い `entities` が 6.0.1 → 9.0.0（試験だけ）。lock で変わるのはこの4件。
- axios は最新の 1.23.0 が公開の翌日だったため避け、修正済みで公開から6週間たつ 1.21.1 に固定した。
- parse5 は 7系に修正版が無い。8系は ESM だけの配布で、CommonJS の jsdom 26 からは Node の `require(esm)` で読む。`engines` の Node 22.22.2 以上と CI の Node 24 はどちらも対応している。
- `npm audit fix --force`（`jest-environment-jsdom` を 30.4.1 へ下げる）は使っていない。audit の水準・試験・coverage の基準は変えていない。
- `jsdom`・`@types/jsdom` が修正済みの parse5 を自分で要求する版に上がったら、`overrides` の parse5 は外せる。

## リスク

低〜中。アプリのコード・DB・権限・送信・CI 定義は変えない。本番の画面に入るのは es-toolkit だけ。戻し方はこの PR の revert。
マージすると main の CI 成功後に本番 Worker へ自動で配信される。

## 検査

2026-12-23・手元（macOS・Node 22.23.3）で、上の lock から `npm ci` し直して実行。

- `npm audit --audit-level=moderate`：更新前は high 7件で失敗、更新後は0件で合格。
- `npm run test:coverage:ci`：927 スイート・20,026 件合格、branches 100%（15,927/15,927）、lines 99.7%。
- `npm run lint`・`npm run lint:debt`（0件）・`npx tsc --noEmit`：合格。
- CI の `node --test` 一式：scripts 44件・`tools/cloudflare` 65件合格、スキップ0。`export-admin-schedules.mjs --check` も合格。
- 静的マイグレーション契約：21件合格。
- `npm run build`（接続先は偽の値）：合格。
- グラフ：画面の試験は recharts をモックしているので、本物の recharts で棒・折れ線・円を jsdom に描き、es-toolkit 1.45.1 と 1.54.0 の出力が一致することを確かめた。
- jsdom 26 と parse5 8：文書全体と断片の解析、位置情報、直列化が動くこと、公表の再現文字（U+DC00 が2つ続く）で落ちないことを確かめた。
- Node 24 の隔離環境（4並列）：20,025 件合格・1件が高負荷で時間切れ。その1件は単独で合格（詳細は `npm-audit-1223.progress.md`）。Node 24 での全件合格は PR の CI で確かめる。
- 未実行：E2E。PR の CI で確かめる。
- 独立検査：本人明示により未実施（2026-12-23）。
