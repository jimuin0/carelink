# 運営への通知の整理（受け渡し記録・4冊目）

前の記録：`/Users/kam/Projects/carelink/work/operator-notify/docs/ai-handoffs/operator-notify-20261212-3.md`
本人の判断（2026-12-12）：恒久的ベストで進めて

- リポジトリ：jimuin0/carelink　ブランチ：feat/operator-notify（比較元 origin/main）

## 根本原因の見直し
3冊目で残った指摘（ON-02・07・16・17 読み合わせの欠け・パス照合・未来日時・件数照合・マイクロ秒／ON-03・12・18 応答待ちの打ち切り／ON-09 知らないオプション）は、アプリ側で書類の表・保存先 API・審査待ちを別々に読み合わせていたことが原因だった。判定を DB の1文の SQL に移し、ページ送り・件数照合・保存先 API の照合そのものを無くした。

## 変更
- migration `20261212090000_operator_notices.sql`
  - `claim_operator_notices(p_now, p_limit, p_keys)`：未送信・7日以内・送信中の印が無いか10分を過ぎた行を、FOR UPDATE SKIP LOCKED で選んで印を付けて返す（同時実行でも二重に送らない。印なしが先）。service_role だけ。
  - `enqueue_operator_reports(p_now, p_daily)`：書類（listing_verification_documents と storage.objects を bucket・name で結合し、保存時刻が p_now 以前48時間以内）を積む。朝の回は確認待ち（保存から24時間以上・未承認）・承認後の店舗情報変更・審査待ち件数を積む。鍵で重複しない。service_role だけ。
- `operator-notice-outbox.ts`：上の2関数を呼ぶ。DB への問い合わせはすべて10秒で打ち切る（abortSignal）。1行の失敗は数えて次へ進む。
- `cron-heartbeat`：積むのに失敗しても送信は行い、run を error で記録する。
- 削除：`listing-evidence-backlog.ts`・`moderation-backlog.ts` とテスト。
- `payjp-operator-notice.ts`：option_key が文字列なら有料オプション（知らない値は「種類を読めませんでした」）。振り分けと同じ判定（ON-09）。
- fingerprint・database.types.ts を更新。

## 合格基準（絞ったもの）
1. 書類の提出は、保存先に実物がある書類だけを1回だけ知らせる（48時間以内・未来は除く）。
2. 朝の確認待ちは24時間以上たった未承認書類のある店舗、変更は承認時と現在の店舗情報が違う店舗。
3. 送信待ちは同時実行で二重に送らず、届かない行が後ろを塞がない。DB の応答が来なくても cron は終わり error を記録する。
4. PAY.JP の対象表記は振り分けと一致する。

## 検査
- 使い捨て postgis 17 に全 migration を当て、2関数を試験データで実行（24時間の境界の前後・重複・印の期限）。期待どおり。
- tsc・lint・lint:debt・test:coverage:ci（925 スイート・19,912 件合格、網羅率の基準を満たす）。

## 本番（本人に確認する）
migration の本番適用とマージ。
