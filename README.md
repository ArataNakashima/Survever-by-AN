# survev-proxy

自分のドメインで [survev.io](https://survev.io) を遊べるようにする、HTTP + WebSocket 対応のリバースプロキシです。
依存は `ws` だけ。Node.js 18 以上で動きます。

## しくみ

| あなたのサイト | 転送先 |
|---|---|
| `/`（クライアント）, `/api/*`, `/team_v2`（WS） | `https://survev.io/...` |
| `/_g/<host>/...`（ゲームサーバーのHTTP/WS） | `https://<host>/...`（`*.survev.io` のみ許可） |

ゲームは本体ドメインとは別のリージョンサーバー（`na.survev.io` など）に WebSocket で接続します。
そこで、HTML / JS / JSON 内のホスト名を次のように書き換えています。

- `survev.io` → `あなたのドメイン`
- `na.survev.io` → `あなたのドメイン/_g/na.survev.io`

クライアントは接続先を `wss://` + ホスト + `/play?gameId=…` と文字列連結で組み立てるため、
ホスト部分にパスが入っていても、プロキシ経由の WebSocket としてそのまま繋がります。
`/_g/` は `*.survev.io` 以外を拒否するので、オープンプロキシにはなりません。

## ローカルで試す

```bash
npm install
npm test          # 書き換えロジックのテスト
npm run dev       # DEBUG=1 で起動 → http://localhost:8080
```

> ローカル（http）ではクライアント側のコードが `wss://` を選ぶ場合があり、対戦まで進めないことがあります。
> 動作確認は https で公開した環境で行ってください。

## デプロイ

WebSocket が使えるホスティングならどこでも動きます（HTTPS は各サービスが終端してくれます）。

### Render（無料プランあり・いちばん簡単）
1. このフォルダを GitHub にプッシュ
2. Render → **New + → Blueprint** → リポジトリを選択（`render.yaml` が自動で使われます）
3. 発行された `https://xxxx.onrender.com` を開く

無料プランは一定時間アクセスがないとスリープするため、初回表示に時間がかかります。

### Fly.io
```bash
fly launch --no-deploy   # Dockerfile を検出。内部ポートは 8080
fly deploy
```

### Docker / VPS
```bash
docker build -t survev-proxy .
docker run -d -p 8080:8080 --restart=always survev-proxy
```
前段に nginx / Caddy を置く場合は WebSocket の Upgrade と
`X-Forwarded-Proto` / `X-Forwarded-Host` を渡してください。Caddy なら次の1行で足ります。

```
example.com {
    reverse_proxy localhost:8080
}
```

## 環境変数

| 変数 | 既定値 | 説明 |
|---|---|---|
| `PORT` | `8080` | 待ち受けポート |
| `UPSTREAM_HOST` | `survev.io` | 転送先ドメイン（自分で立てた survev に向けることも可） |
| `MAX_WS_PER_IP` | `8` | 同一IPからの同時 WebSocket 上限 |
| `DEBUG` | なし | `1` で転送ログを出力 |

## 既知の制限

- **ログイン（Discord / Google など）は使えません。** OAuth のコールバック先が元サイトになるためです。ゲストでのプレイは可能です。
- 遅延は「あなた → プロキシ → ゲームサーバー」の合計になります。プロキシはプレイヤーに近いリージョンに置くのがおすすめです。
- 元サイトの仕様変更（ホスト名、API の形式、Origin チェックなど）で動かなくなる可能性があります。`DEBUG=1` で上流の拒否やエラーを確認できます。
- 全プレイヤーのトラフィックがあなたのサーバーを通ります。帯域と、元サイト側のIPレート制限・BAN の影響にご注意ください。
- 長く安定して使いたい場合は、GPL-3.0 で公開されている [survev 本体](https://github.com/survev/survev) を自分でホストする方が確実です（`HOSTING.md` 参照）。
