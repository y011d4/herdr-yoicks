# スマホへの公開

ブリッジは `127.0.0.1` のみで待ち受けます。そのため、スマホからそのループバックポートへ
トラフィックを運ぶ「何か」が必要です。下の経路から **1 つ** を選び、`public_url`
([設定 (config)](../reference/config) を参照) にスマホが使うアドレスを設定してください。ブリッジ側はどの経路か
を気にしません — ループバック上で PWA と API を配信するだけです。

できれば **正当な証明書付きの HTTPS** を提供する経路を選んでください。それによりページが
*セキュアコンテキスト* になり、Service Worker・「ホーム画面に追加」・Web 通知が有効になります。
プレーンな HTTP でも閲覧はできますが、これらの PWA 機能は無効のままです。

**リバースプロキシ + 独自ドメイン** (Caddy / nginx / Traefik) — 正当な証明書で TLS を終端し、
ブリッジへ転送します。Caddy なら 1 行で、証明書も自動発行されます:

```
# Caddyfile — herdr.example.com の DNS がこのホストを指している必要があります
herdr.example.com {
    reverse_proxy 127.0.0.1:8390
}
```

`"public_url": "https://herdr.example.com"` を設定します (nginx の場合は `/ws` が動くように
WebSocket の `Upgrade` / `Connection` ヘッダを通してください)。

**Cloudflare Tunnel** — ポート開放も公開 IP も不要で、正当な HTTPS が得られます:

```bash
cloudflared tunnel --url http://127.0.0.1:8390   # https://…trycloudflare.com の URL が表示される
```

その URL を `public_url` に設定するか、named tunnel を独自ドメインに紐づけて固定アドレスに
します。

**クイックトンネル** (ngrok、localtunnel、…) — 一番手軽ですが、URL は毎回変わります:

```bash
ngrok http 8390                                  # 正当な証明書付きの https URL が表示される
```

アドレスが毎回変わるので、`public_url` を毎回更新するか、QR ペインを使わずスマホで
`<表示された URL>/#token=<token>` を直接開いてください。

**VPN** (Tailscale、WireGuard、ZeroTier、…) — スマホとマシンを同じプライベートネットワークに
入れます。Tailscale は HTTPS の終端もできるため、別途リバースプロキシは不要です:

```bash
tailscale serve --bg 8390                        # tailnet 内限定の HTTPS、正当な証明書
```

その後 `https://<machine>.<tailnet>.ts.net/#token=<token>` を開きます (停止は
`tailscale serve reset`。`tailscale funnel` は使わないでください)。プレーンな VPN IP を使う
場合は、ブリッジがその IP で待ち受ける必要があります。`"public_url": "http://100.x.y.z:8390"` に加えて
`"host": "100.x.y.z"` も設定してください (既定の `127.0.0.1` にはスマホから届きません)。HTTP では動きますが
セキュアコンテキストにならないため、上記の PWA 機能は無効のままです。必要ならリバースプロキシを前段に置いてください。

どれを選んでも、スマホで `<public_url>/#token=<token>` を開き (接続 QR ペインはまさにこの
リンクを生成します)、Chrome の「ホーム画面に追加」を使います。

## 通知 {#notifications}

アプリは、開いている間は WebSocket でライブに更新されます。アプリがバックグラウンドにある間に、エージェントが
blocked か done になったときに知らせを受けるには、次のようにします (タップでそのペインへジャンプします。Desk からも
届きます。何が届くかは下の表のとおりです):

1. HTTPS の経路 (上記) でアプリを開きます。通知にはセキュアコンテキストが要ります。PC では `http://127.0.0.1`
   もセキュアコンテキストです。
2. Settings (⚙) → **General** → **Notifications** で **Enable notifications** をオンにし、ブラウザに聞かれたら
   許可します。スイッチは端末ごとです。

アプリを閉じている間も知らせを受けるには、PC で `config.json` の `notify_url` に自分の [ntfy](https://ntfy.sh) の
トピックを設定してブリッジを再起動し、ntfy のアプリで同じトピックを購読します ([設定](../reference/config))。

| どこに | 何を | 決めるもの |
|---|---|---|
| スマホの OS の通知 | エージェントや Desk の blocked と done、Desk の警告と期限の来たやること、Claude Code の確認の失敗 (アプリがバックグラウンドの間) | 設定 → **General** → **Enable notifications** (端末ごと) と、ブラウザの許可 |
| [ntfy](https://ntfy.sh) | 同じもの | `config.json` の `notify_url` (未設定なら何も送りません) |
| PC (herdr の通知) | Desk の blocked と done、その警告と期限の来たやること、Claude Code の確認の失敗 | 組み込み。ペインのエージェントについては出しません |
| アプリのトースト | あなたの操作の結果 | 組み込み |
| アプリの音 | アプリを開いている間、それぞれ別の音で鳴ります。Desk の質問が出たとき。Desk のやることリストに新しく項目が載ったとき (**Add to to-do** で頼んだ項目では鳴りません)。Desk の返信が届いたとき (ターンの終わりに 1 回。投稿がいくつでも 1 回で、あなたが中断したターンと、失敗したターンでは鳴りません)。アプリを開いたときや再接続したときにすでにあったものでは鳴りません。開いてから一度もタップもキー入力もしていない間は鳴りません (ブラウザの決まり)。エージェントの状態では鳴らしません (herdr が鳴らします) | 設定 → **General** → **Play sounds** (端末ごと、最初はオン) |
