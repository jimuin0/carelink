# 同じ中身への検査を1回にする（schema-fingerprint、2026-12-23）

論理変更ID：ci-once-1223

## 依頼と合格基準
- 依頼：同じ中身に対する全部のテストを1回だけにする。検査の種類・件数・合否条件は減らさない。マージはこの作業では行わない。
- 合格基準：①PR で合格した中身と取り込み後の中身（tree）が同じと確かめられた push だけ省く ②中身が違う・直接の push・確かめられない・API の失敗では全部流す ③PR の検査は変えない ④秘密情報の検査・定期実行・配信は変えない。

## 前提
- 信頼する入力：GitHub が渡す push の情報と GitHub API の記録。main は巻き戻らない（保護で強制 push を禁止）。
- 想定する異常：API の失敗・遅れ・形の違い、検査の失敗・実行中・やり直し、main の先行、複数コミットの push、別リポジトリからの PR。
- 範囲：`.github/workflows/schema-fingerprint.yml`、`scripts/ci-reuse-pr-result.mjs`、`src/__tests__/ci-reuse-pr-result.test.ts`、この記録。

## 変更
- 判定の job（reuse）を main への push のときだけ先に動かし、`reuse=true` のときだけ `verify` を省く。`verify` の手順（130）は変えていない。
- 判定の job が失敗・時間切れになったときも出力が空になり、`verify` は流れる。
- 判定を `verify` の中の最初の段にせず別の job にした理由：`verify` は130手順あり、中で省くには全手順に条件が要って付け忘れが起き得る。別の job なら DB のコンテナの起動も省ける。
- 配信（deploy-cloudflare.yml）は `ci.yml` の結果だけを見るので影響しない。`verify` は main の必須チェックではない。

## この変更に含めないもの
- `ci.yml`（Lint・Unit・E2E・Security・Contract）：開いている PR #1033・#873 が同じファイルを変えるため、順番待ち。同じ判定を使えるが、次を守ること。
  - Security Audit（秘密情報の検査と、日によって結果が変わる npm audit）は省かず毎回流す。
  - Contract Tests は外部の環境も読むため、省くかどうかを別に決める。
  - 配信は「main への push の CI が成功したコミット」を選ぶ。省いた回も CI 全体は成功になり、配信は止まらない。
- パスで絞った静的な検査（actionlint・権限の lint 等）：数十秒で終わり、判定の job と同程度のため変えない。

必須の試験：`npx jest src/__tests__/ci-reuse-pr-result.test.ts src/__tests__/ci-node-version.test.ts src/__tests__/claude-md-matches-code.test.ts --coverage=false`

## 検査結果
- 手元：ワークフローやスキーマの検査を参照する Jest 37 ファイル 全件（新しい試験を含む）、`tsc --noEmit`、変更ファイルの ESLint、YAML の読み取り、gitleaks に合格。全体の Jest・E2E は手元では流さず、この PR の CI で確かめる（`02b817b4` は全項目合格。その後、試験を待受ソケットを使わない形に直した）。
- 実際の取り込み12件に当てた結果（読み取りだけ）：11件は「省く」、GitHub が PR との対応を返さない1件は「全部流す」。
- 未確認：取り込み後の main で実際に省かれること（取り込み後にしか確かめられない）。
