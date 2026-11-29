# 起動と接続

## 起動 {#starting}

ブリッジを起動する (いずれかの方法):

```bash
herdr plugin action invoke y011d4.yoicks.start   # デタッチしたデーモンとして起動
herdr plugin pane open --plugin y011d4.yoicks --entrypoint server  # ペイン内で可視化して起動
```

続いて、QR コードをスキャンしてスマホを接続します (システムパッケージ `qrencode` が必要。
無い場合は URL の表示にフォールバックします):

```bash
herdr plugin pane open --plugin y011d4.yoicks --entrypoint connect
```

このオーバーレイペインには、接続 URL の QR がアクセストークン付きで表示されます — 設定した
`public_url` があればそれを、無ければ自動検出した Tailscale アドレスを、それも無ければ
`http://127.0.0.1:<port>` を使います。経路の選び方と `public_url` の設定は [スマホへの公開](./phone) を
参照してください。トークンを表示するのはこのペインだけです。`start` / `status`、`server` ペイン、
`bridge.log` はトークンを含まない URL を表示します。トークンは state ディレクトリ (`token` ファイル。
パスはアクションの出力に表示されます) に置かれます。
