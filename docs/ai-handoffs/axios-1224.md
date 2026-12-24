# axios 1.21.1 の脆弱性を依存の更新で解消する（受け渡し記録、2026-12-24）

- 依頼（2026-12-24、本人「axios を直す」）：新しく公表された GHSA-26pv-57r2-4g6r（中程度、1.0.0 以上 1.22.0 未満）で `npm audit --audit-level=moderate` が失敗し、CI の Security Audit が main を含む全 PR で不合格になるため、安全な版へ上げる。
- 合格基準：監査が0件。変わる依存は axios と、その不要になった依存だけ。監査の水準・試験・coverage の基準は変えない。
- 範囲：`package.json`・`package-lock.json`・この記録。

## 変更
- `overrides` の axios を 1.21.1 → 1.22.0。lock では、axios が使わなくなった `proxy-from-env` 2.1.0 が消える。ほかの依存は変わらない。
- 最新の 1.23.0 は公開の2日後だったため避け、修正済みで公開から3週間たつ 1.22.0 に固定した。

## 影響
- axios は `@line/liff` → `@line/bot-sdk` の任意の依存で入る。アプリのコード（`src`）からは参照していない。
- アプリのコード・DB・権限・送信・CI 定義・環境変数は変えない。戻し方はこの PR の revert。
- マージすると、main の CI 成功後に本番 Worker へ自動で配信される。

必須の試験：`node --test tools/cloudflare/*.test.mjs`

## 検査（2026-12-24・手元、macOS・Node 22.23.3、上の lock から `npm ci` し直して実行）
- `npm audit --audit-level=moderate`：更新前は中程度1件で失敗、更新後は0件で合格。
- `npm run test:coverage:ci`：929 スイート・20,087 件合格、coverage の基準（branches 100%）も合格。
- `npx tsc --noEmit`・`npm run lint`・`npm run lint:debt`（0件）：合格。
- CI の `node --test` 一式：scripts 44件・`tools/cloudflare` 65件合格、スキップ0。静的マイグレーション契約 21件合格。
- LIFF の配布物（`@line/liff`・`@liff/*` の js・mjs・cjs）にも、`src` にも、axios と `@line/bot-sdk` の参照は無い。
- 手元では未実行：本番ビルドと E2E。PR の CI で確かめる。
