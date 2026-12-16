# 依存パッケージの更新
semver の6系は6.3.2、7系は7.8.6に統一。旧版を個別に持っていた4箇所はルートの7系を使う。既存の監査条件、アプリ、配信設定の変更なし。npm ci、npm ls semver --all、npm audit --audit-level=moderate、Node下限試験、Cloudflare試験、型検査、lint、lint:debt、全体試験で確認した。GitHub Actionsは別途確認する。
