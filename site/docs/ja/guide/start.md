# はじめての Desk

何も動いていない状態から、ワーカーが最初のタスクを終えるまでを、PC だけで進めます。スマホはそのあとです。
Yoicks を[インストール](./install)してあり、Claude Code に Claude のサブスクリプションでログインしていることが前提です。

## 1. ブリッジを起動する {#starting}

```bash
herdr plugin action invoke y011d4.yoicks.start
```

アクションはバックグラウンドで動きます。終わると `herdr plugin log list --plugin y011d4.yoicks` に出力が出て、
ブリッジの URL が載ります (トークンは載りません)。ペインの中で動かすときは
[ブリッジの管理](../reference/cli#managing-the-bridge) を参照してください。

この操作は最初の 1 回だけです。以後、ブリッジは herdr と一緒に起動します。herdr のサーバーが起動するたび
(再起動のあとなど) にプラグインの起動フックが同じ `start` を実行し、ブリッジが動いていれば何もしません。
止めるには `config.json` に `"autostart": false` を書きます ([`autostart`](../reference/config#autostart))。

## 2. PC でアプリを開く {#open}

```bash
herdr plugin pane open --plugin y011d4.yoicks --entrypoint connect
```

このペインには QR コード (`qrencode` があれば) と、その下にアクセストークン付きの接続 URL が出ます。設定した
`public_url` があればそれ、無ければ自動検出した Tailscale のアドレス、それも無ければ `http://<host>:<port>/#token=…`
です (ほかを設定していなければ `127.0.0.1:8390`)。PC のブラウザでその URL を開きます。ブリッジが既定の `host`
(`127.0.0.1`) で待ち受けている間は、ペインにどのアドレスが出ていても、PC では同じトークンで
`http://127.0.0.1:<port>/#token=…` を開けます。トークンを表示するのはこのペインだけです。`start` / `status`、
`server` ペイン、`bridge.log` はトークンを含まない URL を表示します。トークンは state ディレクトリ (`token` ファイル。
パスはアクションの出力に表示されます) に置かれます。

`default` という名前の Desk が、止まった状態で出ます。Desk とは何かの 1 行と **Start** があれば OK です。

## 3. Desk を起動する {#start-desk}

**Start** を押します。ブリッジが Desk の orchestrator を、既定の Claude アカウントで、ブリッジ自身の `claude -p` として
起動します。動き出すと、Desk は下に入力欄のあるチャットになり、ステータスバーにモデルと使用量が出ます。

**Start** が断られたときは、アプリが理由を出します。多いのは、Claude Code がサブスクリプションでログインしていない
場合です (`claude auth status` で確かめます)。[その設定](../reference/config#desk-run)で変えないかぎり、Desk が API キーで動くことはありません。

## 4. タスクを渡す {#first-task}

入力欄にタスクを書いて送ります。リポジトリを名指ししてください。たとえば:

```text
~/src/o/r でワーカーを 1 つ起動して、コードの中の TODO コメントを一覧にさせ、見つけたものを教えて。
```

こう見えれば OK です:

- チャットに `[yoicks] started <name> (pane …) in …` という薄い行が出ます。orchestrator がワーカーを起動しました。
  PC の herdr では、ワーカーが新しいタブで動きます。行の中の名前を押すと、チャットがそのワーカーの[話題](./desk#topics)
  だけになり、もう一度押すと herdr でワーカーが開きます。
- ワーカーが質問で止まったときは (初めて開くフォルダを信頼するかを Claude Code が尋ねる、など)、**Needs you** に出て、
  チャットにも何を尋ねているかのカードが出ます。そこで答えるか ([止まっている worker に答える](./desk#worker-asks))、
  ワーカーを開いてそのペインで答えてください。準備ができると、orchestrator がタスクを送ります。
- ワーカーが終わると、`[yoicks] <name>: working → done` という薄い行で orchestrator が起き、結果を読んでチャットで
  報告します。
- orchestrator があなたに選んでほしいときは、入力欄の上に回答パネルが出るか、返事の中で選択肢を説明します ([質問](./desk#questions))。

## 次に {#next}

- [スマホへの公開](./phone): 経路を用意して、同じ接続ペインの QR をスマホで読み取ります。
- [orchestrator](./orchestrators#rules): その orchestrator 自身の規則。受け持つリポジトリや、答える言語など。
- [Desk](./desk): Desk でできることの残り。
