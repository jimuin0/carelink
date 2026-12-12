# support@ に届いたメールを Slack に知らせる（受け渡し記録・3冊目）

前の記録：`/Users/kam/Projects/carelink/work/support-mail-slack/docs/ai-handoffs/support-mail-slack-20261212-2.md`

- リポジトリ：jimuin0/carelink　ブランチ：feat/support-mail-slack（比較元 origin/main）
- 本人の依頼（2026-12-12）：「メールで届いた問い合わせの漏れも直して」「恒久的ベストで進めて」

## 根本原因の見直し（件名・Retry-After の指摘が続いたことについて）
「読めないものを弾く」方式で例外を1つずつ足していたため、規格の外の入力が見つかるたびに指摘が出た。今回は**許す形だけを文法で列挙**し、それ以外はすべて「件名を読めませんでした」／既定の待ち時間にした。

## 合格基準（絞ったもの）
1. 件名の encoded-word は次の形だけを読む。それ以外の `=?` で始まる語が1つでもあれば件名全体を「件名を読めませんでした」。
   - `=?<charset>[*<lang>]?<B|Q>?<text>?=`、1語75字以内。
   - charset：utf-8・us-ascii・iso-8859-1・iso-2022-jp・shift_jis・euc-jp・windows-31j（大文字小文字は問わない）。us-ascii は 0x80 以上のバイトを含めば読めない。
   - lang：RFC 2231 の `*ja`・`*ja-JP` 形（英字1〜8、`-` 区切り英数1〜8）。
   - B：空でない正しい base64。Q：空でない、印字可能 ASCII（`=` `?` 空白を除く）か `=XX`。
   - 語の区切りは空白・タブ・CR・LF だけ（NBSP 等は区切りではない）。隣り合う encoded-word の間の区切りだけ詰める。
2. Retry-After：数字だけのとき、先頭のゼロを除いた値の秒数を待つ（30秒を上限、6桁以上は30秒）。それ以外は既定（2秒）。
3. Slack：2xx で本文の ok=true と空でない ts を確かめたら成功。3xx は追わずに失敗、429・5xx・通信切れはやり直す（最大3回）。
4. 転送が Slack より先。転送失敗は宛先を含まない例外。転送先が未登録なら自動・手動とも配信しない。本文は Slack に載せない。

## 指摘への対応（2冊目の最後の判定・f9c64985）
| ID | 対応 |
|---|---|
| SUPMAIL-02 | 先頭ゼロを除いた桁数で判定（000008→8秒） |
| SUPMAIL-03 | charset の許可一覧と us-ascii のバイト検査、lang の形、区切り文字を空白・タブ・CRLF に限定 |

## 検査
`node --test tools/cloudflare/*.test.mjs` 56 件合格。tsc・lint 合格。
