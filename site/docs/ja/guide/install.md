# インストール

## 必要要件 {#requirements}

- [herdr](https://herdr.dev) >= 0.9.5 ([対応状況](#compatibility) を参照)
- Linux (amd64、arm64)。macOS (Apple シリコン、Intel) は試験的な対応です。
- Claude Code (`claude`。ネイティブのインストーラーで入れたもの。npm で入れたものについては
  [既知の制限](../reference/troubleshooting#known-limitations) を参照)。Claude のサブスクリプションでログインしておきます。
  Desk はこれで動き、API キーでは動きません。確かめている版は [対応状況](#compatibility) を参照してください。
- ほかにインストールするものはありません。プラグインはビルド済みのバイナリ 1 つで、インストール時に
  `sh`、`curl` か `wget`、`sha256sum` か `shasum` という普通の道具で取得し、検証します。Node.js も
  Go も要りません。
- スマホから使うには、ブリッジに到達する手段 — リバースプロキシ、トンネル、または VPN
  ([スマホへの公開](./phone) を参照)。Tailscale は手軽な選択肢の一つで、必須ではありません。PC では、そのブラウザから
  そのまま届きます。
- 任意のコマンド (あれば使います):
  - `git` 2.31 以上 — カードのブランチ名、worktree、ワーカーをチェックアウトの中でだけ起動すること
  - `qrencode` — 接続用の QR コード (無ければ接続ペインは URL を表示します)
  - `tailscale` — ブリッジを `tailscale serve` の後ろに置いたとき、接続 URL を自動で検出します
  - `direnv` — ワーカーのための、ディレクトリごとの Claude アカウント (新しい worktree も含みます。[`yoicks` のコマンド](../reference/cli) を参照)
  - `gh` — `worktree remove` が squash merge されたブランチを見分けます

## 対応状況 {#compatibility}

| | 状況 |
| --- | --- |
| Linux amd64 | 対応。日常的に使っています |
| Linux arm64 | 対応。CI が arm64 でテスト (偽の herdr を相手にしたブリッジの動作を含む) を回しています。本物の herdr ではまだ動かしていません |
| macOS arm64 / amd64 | 試験的。両方ともビルドしますが、CI で単体テストを回しているのは arm64 だけです。本物の herdr ではまだ動かしていません。[既知の制限](../reference/troubleshooting#known-limitations) を参照 |
| herdr | 0.9.5 (ソケットの protocol 22) で確認。ほかの protocol では、ブリッジが `bridge.log` に警告を出し、`status` にも表示します |
| Claude Code | 公開された最新の 10 版のうち、毎晩の確認 (Desk の `claude -p` のストリームと、ワーカーのターミナルでの質問) を通ったもの ([対応する版](../development#supported-versions))。チャット表示が読む transcript の形も含みます。ほかの版では、Desk 自身の `claude` でもワーカーのものでも、Desk に警告が出て、そのまま動きます |

Windows は対象外です (herdr が動きません)。バイナリは静的にリンクしている (`CGO_ENABLED=0`) ので、
glibc でも musl でも、どの Linux ディストリビューションでも動きます。

## セットアップ {#setup}

リリースを GitHub から直接インストールします:

```bash
herdr plugin install y011d4/herdr-yoicks --ref v0.1.0
```

clone もビルドも不要です。`herdr plugin install` はマニフェストの `[[build]]`
(`scripts/plugin-build.sh release`) を実行します。これは、その版の OS と CPU に合うバイナリを
[GitHub のリリース](https://github.com/y011d4/herdr-yoicks/releases) から取得し、そのタグの
リポジトリにコミットされた `release/checksums.txt` の SHA-256 と照らし合わせます。合わないバイナリは
インストールしません。(`--ref` を付けないと herdr は既定のブランチを入れ、その `herdr-plugin.toml` に
書かれた版のリリースを取得します。) ローカルのチェックアウトで開発したい場合は[開発](../development) を参照してください。

インストールのプレビューにはプラグインの起動フックも出ます。herdr のサーバーが次に起動したときから、ブリッジは
herdr と一緒に起動します ([`autostart`](../reference/config#autostart) で止められます)。それまでは
[はじめての Desk](./start#starting) のとおりに起動してください。

## 更新 {#updating}

ブリッジを止め、更新し、起動し直します。この順番を守ってください。更新でプラグインのディレクトリが
変わるので、新しい `stop` は古いバイナリが起動したブリッジを見つけられないことがあります:

```bash
herdr plugin action invoke y011d4.yoicks.stop   # 終わるまで待つ
herdr plugin update                               # または: herdr plugin install … --ref v<新しい版>
herdr plugin action invoke y011d4.yoicks.start
```

Desk は何もしなくてかまいません。ブリッジの再起動で、動いていたものはセッションを再開し、再開した
セッションは新しい rules を読みます。

## 前の版に戻す {#rolling-back}

前のリリースに戻すときは、ブリッジを止め、その版を入れ直して起動します:

```bash
herdr plugin action invoke y011d4.yoicks.stop   # 終わるまで待つ
herdr plugin uninstall y011d4.yoicks            # トークン、config、orchestrator のディレクトリは残る
herdr plugin install y011d4/herdr-yoicks --ref v<前の版>
herdr plugin action invoke y011d4.yoicks.start
```

link したチェックアウト ([開発](../development) を参照) は、代わりに `sh scripts/redeploy.sh <commit>` で戻します。

## アンインストール {#uninstalling}

```bash
herdr plugin action invoke y011d4.yoicks.stop
herdr plugin config-dir y011d4.yoicks            # アンインストールの前に config ディレクトリを控える
herdr plugin uninstall y011d4.yoicks
```

`herdr plugin uninstall` はファイルを残します。要らないものを消してください:

- インストールしたチェックアウト: `~/.config/herdr/plugins/github-installations/y011d4.yoicks-*`
  (古い herdr では `~/.config/herdr/plugins/github/y011d4.yoicks-*`)
- state ディレクトリ `~/.local/state/herdr/plugins/y011d4.yoicks` (`$XDG_STATE_HOME` があればその下):
  アクセストークン、`bridge.log`、`pane-profiles.json`
- 上で控えた config ディレクトリ (`config.json`)
- `~/.local/share/herdr-yoicks` (`$XDG_DATA_HOME` があればその下):
  Desk のディレクトリ `desks/` (設定と環境変数、やることリスト、セッション、自分で書いた `local.md`) と、外した Desk (`removed/`)
