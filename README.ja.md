<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/public/icons/lockup.svg">
    <img src="site/docs/public/lockup-light.svg" alt="Yoicks" width="300">
  </picture>
</p>

# herdr-yoicks

[English](./README.md) | **日本語**

*Yoicks! And away.*

たくさんのコーディングエージェントを、そのうちの 1 つを通して同時に動かすための [herdr](https://herdr.dev) プラグインです。
仕事は **orchestrator** に渡します。**Desk** で話しかける Claude Code のエージェントです。orchestrator はタスクごとにワーカーを
起動し (同じリポジトリを並行して変更するものは、それぞれ専用の git worktree で)、進み具合を追い、終わったときやあなたが要る
ときだけ戻ってきます。あなたにしかできないことはやることリストに残し、それを見張るスケジュールを足せば
PR がマージされたあとも先へ進みます。小さなローカルのブリッジが、そのすべてをスマホや PC のブラウザに届けます。アカウントもクラウドも要りません。

**ドキュメント: https://yoicks.y011d4.com/docs/ja/** (English: https://yoicks.y011d4.com/docs/en/)

<p align="center">
  <img src="site/static/screens/desk-pc.webp" width="800"
    alt="PC の Yoicks: 左端に Desk のレール、その右にあなたを待っているもの、やることリスト、エージェントの並ぶ Desk の列、中央に orchestrator とのチャット、右にその話題">
</p>

## インストール

Yoicks はまだリリース前で、リリースされた版はありません。そのため `herdr plugin install` ではインストールできません。
最初のリリースまでは、main からビルドし、そのチェックアウトを herdr に link します。

Linux (amd64 か arm64。macOS は試験的な対応) の [herdr](https://herdr.dev) 0.9.5 以降、ビルドに使う `git`、Go、Node.js
(版は[インストール](https://yoicks.y011d4.com/docs/ja/guide/install)を参照)、スマホからブリッジへ届く経路
(リバースプロキシ、トンネル、VPN のどれか) が必要です。

```bash
git clone https://github.com/y011d4/herdr-yoicks
cd herdr-yoicks
sh scripts/plugin-build.sh          # Web UI、次に bin/yoicks
herdr plugin link "$(pwd)"
```

次に、スマホからの経路を用意し、スマホが使うアドレスをプラグインの `config.json` の `public_url` に書きます
(そのディレクトリは `herdr plugin config-dir y011d4.yoicks` で表示されます。[スマホへの公開](https://yoicks.y011d4.com/docs/ja/guide/phone) を参照)。
これが無いと、接続用の QR は見つけた Tailscale のアドレスを使い、それも無ければスマホでは開けない
`http://127.0.0.1:<port>` になります。そのあとブリッジを起動し (最初の 1 回だけ。herdr が次に起動したときからは
herdr と一緒に起動します)、QR を読み取ります:

```bash
herdr plugin action invoke y011d4.yoicks.start                      # ブリッジをデーモンとして起動
herdr plugin pane open --plugin y011d4.yoicks --entrypoint connect  # スマホで読み取る QR コード
```

## ドキュメント

| ページ | 内容 |
| --- | --- |
| [Yoicks とは](https://yoicks.y011d4.com/docs/ja/) | orchestrator がすること、全体の構成、用語 |
| [インストール](https://yoicks.y011d4.com/docs/ja/guide/install) | 必要要件と対応状況、更新、前の版に戻す、アンインストール |
| [はじめての Desk](https://yoicks.y011d4.com/docs/ja/guide/start) | ブリッジ、PC でアプリを開く、Desk の最初のタスク |
| [スマホへの公開](https://yoicks.y011d4.com/docs/ja/guide/phone) | リバースプロキシ、トンネル、VPN と HTTPS、通知 |
| [Desk](https://yoicks.y011d4.com/docs/ja/guide/desk) | orchestrator とのチャット、質問、Desk を起こすもの、やることリスト |
| [エージェントとペイン](https://yoicks.y011d4.com/docs/ja/guide/app) | エージェントのメニュー、ペイン表示のジェスチャー、終わったペインを閉じること |
| [orchestrator](https://yoicks.y011d4.com/docs/ja/guide/orchestrators) | ディレクトリ、rules、Claude アカウント |
| [スケジュール](https://yoicks.y011d4.com/docs/ja/guide/schedules) | 決めた時刻に、またはコマンドが新しいものを見つけたときに Desk を起こす。レシピ |
| [設定 (config)](https://yoicks.y011d4.com/docs/ja/reference/config) | どこで何が決まるか、`config.json` のすべてのキー |
| [ファイルとディレクトリ](https://yoicks.y011d4.com/docs/ja/reference/files) | Yoicks が読み書きするファイルと、それを書くもの |
| [yoicks のコマンド](https://yoicks.y011d4.com/docs/ja/reference/cli) | プラグインのアクションとペイン、どのエージェントでもほかのエージェントを動かせる CLI |
| [API](https://yoicks.y011d4.com/docs/ja/reference/api) | スクリプト用の REST と WebSocket |
| [セキュリティモデル](https://yoicks.y011d4.com/docs/ja/reference/security) | トークン、待ち受けるアドレス、外へ出るもの |
| [困ったとき](https://yoicks.y011d4.com/docs/ja/reference/troubleshooting) | 既知の制限、確かめること |
| [開発とリリース](https://yoicks.y011d4.com/docs/ja/development) | ソースからのビルド、テスト、Claude Code の確認、CI、リリース |

ドキュメントのソースは [`site/docs/`](site/docs/) にあります (英語と日本語で同じページ)。[`CLAUDE.md`](CLAUDE.md) は、この
リポジトリで作業するエージェント向けです。

## ライセンス

[MIT](LICENSE)
