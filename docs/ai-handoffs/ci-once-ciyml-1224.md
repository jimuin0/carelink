# 同じ中身への検査を1回にする（ci.yml、2026-12-24）

## 依頼と合格基準
- 依頼：同じ中身に対する全部のテストを1回だけにする。検査の種類・件数・合否条件は減らさない。`schema-fingerprint.yml`（PR #1041）に続く2つ目で、`ci.yml` を対象にする。
- 合格基準：①PR で合格した中身と取り込み後の中身（tree）が同じと確かめられた push だけ、Lint・Unit・E2E を省く ②中身が違う・直接の push・確かめられない・API の失敗では全部流す ③PR の検査は変えない ④秘密情報の検査・npm audit・外部の環境を読む検査・定期実行・配信の仕組みは変えない。

## 前提
- 信頼する入力：GitHub が渡す push の情報と GitHub API の記録。main は巻き戻らない（保護で強制 push を禁止）。
- 想定する異常：API の失敗・遅れ・形の違い、検査の失敗・実行中・やり直し・省略、main の先行、複数コミットの push、別リポジトリからの PR。
- 範囲：`.github/workflows/ci.yml`、`src/__tests__/ci-reuse-pr-result.test.ts`、`src/__tests__/salon-storage-upgrade-guard.test.ts`、この記録。判定の道具 `scripts/ci-reuse-pr-result.mjs` は変えない。

## 変更
- 判定の job（reuse）を main への push のときだけ先に動かし、`reuse=true` のときだけ `Lint & Type Check`・`Unit Tests + Coverage`・`E2E Tests (Playwright)` を省く。3つとも PR で1回目に合格していることを、ジョブごとに確かめる。
- `Security Audit` と `Contract Tests` は判定につながず、毎回流す。
- `E2E` は、これまでどおり `Lint` の合格後だけに動く。
- `PR Coverage Comment` の条件を書き直した。PR では判定の job が飛ばされ、その先の job は既定の条件だと連鎖して飛ばされるため。動く条件（PR で Unit が合格したとき）は変わらない。
- `salon-storage-upgrade-guard.test.ts` は E2E の job に条件を付けることを禁じていた。E2E が黙って止まるのを防ぐ守りを残すため、上の条件と文字どおり一致する1つだけを認め、条件を変えた・逆にした・判定を外した場合に落ちることを負の対照で固定した。

## 影響
- 配信（deploy-cloudflare.yml）は「main への push の CI が success のコミット」を選ぶ。省いた回も、流した検査が合格すれば CI 全体は success になる。`Security Audit` か `Contract Tests` が落ちれば failure になり、配信されない。
- 省いた回は main の CI が約20分短くなり、その分だけ配信が早く始まる。
- 省いた回は main 側の成果物（カバレッジ・Playwright の報告・生成した型）が残らない。同じ中身の PR 側には残る。main 側の成果物を読む処理は無い。
- 対象の3つの job は、イベントの種類・枝の名前・Secret（自動発行のトークンを除く）で動きが変わらない。
- 開いている PR #1033・#873 も `ci.yml` を変える。待たずに進めるのは本人の判断（2026-12-24「待たずに進める」）。

必須の試験：`npx jest src/__tests__/ci-reuse-pr-result.test.ts src/__tests__/salon-storage-upgrade-guard.test.ts src/__tests__/local-supabase-contract-gate.test.ts src/__tests__/local-rest-diagnostic.test.ts src/__tests__/ci-node-version.test.ts --coverage=false`

## 検査結果
- 手元：ワークフローを参照する Jest 34 ファイル 510件、`tsc --noEmit`、変更した試験の ESLint に合格。全体の Jest・E2E は手元では流さず、この PR の CI で確かめる。
- 実際の取り込み12件に当てた結果（読み取りだけ）：12件とも「省く」。
- 最初の CI（`706814c2`）は2件が不合格。どちらもこの変更の外で、検査の基準は変えていない。
  - Security Audit：axios 1.21.1 の新しい脆弱性。別の PR #1043 で直し、main を取り込んで CI を最初から流し直す。
  - E2E：`salon-legacy-resume.spec.ts:231` が Mobile Safari で1回目に失敗し、やり直しで合格（不安定な試験は不合格とする設定）。#1043 の CI では合格。原因は未調査。
- 未確認：取り込み後の main で実際に省かれること（取り込み後にしか確かめられない）。
