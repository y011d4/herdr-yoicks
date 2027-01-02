# インストール

## 必要要件 {#requirements}

- [herdr](https://herdr.dev) >= 0.9.5 ([対応状況](#compatibility) を参照)
- Linux (amd64、arm64)。macOS (Apple シリコン、Intel) は試験的な対応です。
- Claude Code (`claude`。ネイティブのインストーラーで入れたもの。npm で入れたものについては
  [既知の制限](../reference/troubleshooting#known-limitations) を参照)。Claude のサブスクリプションでログインしておきます。
  Desk はこれで動き、[Desk の設定](../reference/config#desk-run)で変えないかぎり、API キーでは動きません。確かめている版は [対応状況](#compatibility) を参照してください。
- ビルドに使うもの: Yoicks はまだリリース前なので、いまはソースからビルドします ([セットアップ](#setup))。clone に使う `git`、Go
  (`go.mod` の版)、Node.js 26.x (`package.json` の `engines`) が要ります。pnpm は無くてもかまいません。無ければ、
  `package.json` が固定している版を Node.js の `npx` で動かしてビルドします。版がリリースされたら、インストールは
  そのビルド済みのバイナリを取得するようになり、Go も Node.js も要らなくなります。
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

Yoicks はまだリリース前で、リリースされた版はありません。そのため `herdr plugin install y011d4/herdr-yoicks` では、
`--ref` を付けても付けなくても、インストールできません。ビルドの手順 `scripts/plugin-build.sh release` が
`herdr-plugin.toml` に書かれた版のリリースのバイナリを取得しようとし、それが公開されていないので、herdr は何もインストールしません。

最初のリリースまでは、main からインストールします。clone してビルドし、そのチェックアウトを herdr に link します:

```bash
git clone https://github.com/y011d4/herdr-yoicks
cd herdr-yoicks
sh scripts/plugin-build.sh          # Web UI、次に bin/yoicks を、このチェックアウトからビルド
herdr plugin link "$(pwd)"
```

herdr はそのチェックアウトからプラグインを動かすので、チェックアウトは移さずに残してください。link したプラグインでは、
herdr はビルドの手順を実行しません。ビルドするのは `scripts/plugin-build.sh` で、そのたびにチェックアウトをそのまま
ビルドします。[開発](../development)でも同じ形で使います。

プラグインには起動フックがあります。herdr のサーバーが次に起動したときから、ブリッジは herdr と一緒に起動します
([`autostart`](../reference/config#autostart) で止められます)。それまでは [はじめての Desk](./start#starting) のとおりに起動してください。

## 更新 {#updating}

チェックアウトで、ブリッジを止め、pull してビルドし、起動し直します。`herdr plugin update` は link したプラグインを飛ばします:

```bash
herdr plugin action invoke y011d4.yoicks.stop   # 終わるまで待つ
git pull
sh scripts/plugin-build.sh
herdr plugin link "$(pwd)"                        # herdr-plugin.toml が変わったときだけ。herdr は読んだマニフェストを持ち続ける
herdr plugin action invoke y011d4.yoicks.start
```

`sh scripts/redeploy.sh main` は、これをブリッジを止める時間を短くして行います。止める前にビルドし、Desk の手が空くのを待ち、
CI が通ったコミットだけをデプロイします。`jq` と `curl`、その CI の確認に `gh` が要ります ([開発](../development))。

Desk は何もしなくてかまいません。ブリッジの再起動で、動いていたものはセッションを再開し、再開した
セッションは新しい rules を読みます。

## 前の版に戻す {#rolling-back}

前のコミットに戻すときは、そのコミットをチェックアウトして同じことをします (`git checkout main` と `git pull` で最新に戻ります):

```bash
herdr plugin action invoke y011d4.yoicks.stop   # 終わるまで待つ
git checkout <commit>
sh scripts/plugin-build.sh
herdr plugin action invoke y011d4.yoicks.start
```

`sh scripts/redeploy.sh <commit>` でも同じことができます。こちらは CI を待ちません。

## アンインストール {#uninstalling}

```bash
herdr plugin action invoke y011d4.yoicks.stop
herdr plugin config-dir y011d4.yoicks            # unlink の前に config ディレクトリを控える
herdr plugin unlink y011d4.yoicks
```

`herdr plugin unlink` はファイルを残します。要らないものを消してください:

- clone したチェックアウト
- state ディレクトリ `~/.local/state/herdr/plugins/y011d4.yoicks` (`$XDG_STATE_HOME` があればその下):
  アクセストークン、`bridge.log`、`pane-profiles.json`
- 上で控えた config ディレクトリ (`config.json`)
- `~/.local/share/herdr-yoicks` (`$XDG_DATA_HOME` があればその下):
  Desk のディレクトリ `desks/` (設定と環境変数、やることリスト、セッション、自分で書いた `local.md`) と、外した Desk (`removed/`)
