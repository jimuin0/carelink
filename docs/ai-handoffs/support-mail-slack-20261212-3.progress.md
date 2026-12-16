# 指摘への対応（support-mail-slack-20261212-3）

| ID | 対応 | コミット |
|---|---|---|
| SUPMAIL-02 | 無効な Retry-After の待ち時間は毎回2秒（倍にしない）。前後の空白は SP・HTAB だけ除く | f3d012bd |
| SUPMAIL-03 | base64 は再符号化して元と一致するものだけ読む。ISO-8859-1 はバイト番号どおりの文字にする | f3d012bd |

試験：`node --test tools/cloudflare/*.test.mjs` 56 件合格。tsc・lint 合格。差分の検査は 56acc6bb で合格。
