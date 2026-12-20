# Render の定期実行を4本から2本へまとめる（受け渡し記録）

- リポジトリ：jimuin0/carelink　ブランチ：claude/infra-cron-merge-1220（比較元 origin/main `57657e04`）
- 本人の依頼（2026-12-20）：「定期実行の統合を進めて」「見送らない」、6処理の時刻を5分ずらすことへ「ずらしてよい」
- リスク：高（定期実行の時刻・対象、予約リマインドの送信時刻、render.yaml）。独立検査の対象
- 本番の切替（main への取り込み、`CARELINK_CRON_MERGE_FROM` の登録、旧2サービスの停止）は未承認。段階ごとに本人へ確認する

## 方式
- 業務の3サービスを `carelink-webhook-retry`（15分ごと）1つにまとめる。死活監視 `carelink-health-check` は分離のまま変えない。
- Render は同じ定期実行を重ねず、前の実行が終わるまで次を遅らせる。起動間隔15分（要求の打ち切り5分より長い）を保つため、6処理の時刻を15分刻みへ5分だけ動かす。
- 担当と時刻は `CARELINK_CRON_MERGE_FROM` を境に同時に切り替わる。判定は予定時刻だけで行う。未設定なら今と同じ担当・同じ時刻のまま。
- 切替時刻は毎時52分だけを受け付ける（新旧どちらの予定時刻もその時間内はすべて終わり、次の時間は始まっていない）。それ以外は処理を呼ばずに失敗する。
- 予備の `.github/workflows/cron.yml`（GitHub 上で停止中）は、同じ毎時0分になる2処理を両方呼べるようにした。

## 合格基準
1. 切替時刻が未設定なら、3サービスとも担当・時刻が変更前と分単位で同じ（8日間の全分で照合）。
2. 切替の前後で、どの処理も実行回数が変更前と同じ（二重も漏れも無い）。起動が遅れても担当は変わらない。
3. 切替後、旧2サービスは何も呼ばない。1処理の失敗で同時刻の他の処理は止まらず、実行は失敗として残る。
4. 予約リマインドは JST 9 時台に1回だけ送る（送る相手・文面は変更なし）。
5. 時刻の正本・render.yaml・cron.yml・schedules.json・CLAUDE.md の表が一致する。
6. 文書の切替手順と戻し方が、コードの動きと矛盾しない。

## 既知の制約
- 旧2サービスが古いコードのまま切替時刻を迎えると二重実行になる。手順で、3サービスとも新しい版になったことを先に確かめる。
- 停止した定期実行に最低料金がかかるかは Render の文書に記載が無い。請求で確かめる。
- CLAUDE.md は、時刻の正本と一致しないと `claude-md-matches-code.test.ts` が落ちる表6行と、サービス数の記述1か所だけを変えた。作業の規則は変えていない。

## 検査
必須の試験：`npx jest --coverage=false cron-dispatch cron-jobs-drift render-yaml-drift reminder-schedule booking-reminder claude-md-matches-code`
必須の試験：`node --test scripts/export-admin-schedules.test.mjs`

2026-12-20、手元（macOS・Node 22.23.3。CI は Node 24）で CI 定義と同じ検査を実行した。
- 全単体試験 927 suites・20,018件 合格、分岐カバレッジ 100%・行 99.7%
- lint、React Compiler の負債検査、型検査 合格。Node 試験 109件 合格、`export-admin-schedules.mjs --check` 一致
- 静的な契約試験 21件 合格、npm audit（moderate 以上）0件
- 未実行：E2E と実 DB の契約試験。この変更は画面・DB を変えない。PR の CI で確かめてから取り込む
