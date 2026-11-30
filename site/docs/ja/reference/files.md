# ファイルとディレクトリ

yoicks が読み書きするファイルとディレクトリを、場所ごとに並べます。
各行には、誰が書くかと、それが何かを書いています。
書くのは **yoicks** (ブリッジか `yoicks` のコマンド)、**あなた**、**Claude Code**、またはほかの道具です。
*書き直し* とあるものは、ブリッジの起動時と、その orchestrator を起動するたびに yoicks が書き直すので、編集しても消えます。

パスは既定のものです。
`~/.local/share` は `$XDG_DATA_HOME` があればそれ、`~/.local/state` は `$XDG_STATE_HOME`、タイマーの `~/.config` は `$XDG_CONFIG_HOME` があればそれです。
herdr のプラグインのコマンドの中では、状態のディレクトリは `$HERDR_PLUGIN_STATE_DIR`、設定のディレクトリは `$HERDR_PLUGIN_CONFIG_DIR` です。
ソケットの場所は `$HERDR_SOCKET_PATH` で変わります。

## herdr のディレクトリ: 設定とバイナリ {#herdr-dir}

```text
~/.config/herdr/
├── herdr.sock           herdr: ソケット。ブリッジはここから入る
└── plugins/
    ├── config/y011d4.yoicks/
    │   ├── config.json  あなた: プラグインの設定
    │   └── env.json     あなた (とアプリ): Home の環境変数。秘密も入ります (0600)
    └── github-installations/y011d4.yoicks-…/
        └── bin/yoicks   herdr (インストールと更新で): バイナリ
```

設定のディレクトリは `herdr plugin config-dir y011d4.yoicks` で表示できます。
[`config.json`](./config) を編集したらブリッジを再起動します。アプリの Settings が、再起動を待っているキーを知らせ、そこから再起動もできます。PR watch、定期の確認、public URL、起動プロファイルは (**General** で) そこでも変えられ、Home の項目は **Homes** (その Home の **Label, account and environment**) で変えられます。どちらもこのファイルに書かれます。
リンクしたプラグインは、代わりに[そのチェックアウト](#checkout)の `bin/yoicks` を動かします。

## Home のディレクトリ {#home-dirs}

```text
~/.local/share/herdr-yoicks/
├── homes/
│   └── <name>/                  Home ごとに 1 つ (無ければ default)
│       ├── state/               yoicks: 編集するものではありません
│       │   ├── session.json     セッション、モデル、使用量
│       │   ├── mcp.json         その MCP の設定
│       │   ├── todos.json       やることリスト
│       │   └── schedules.json   スケジュールの直近の実行
│       ├── backups/local.md/    yoicks: 保存の前の local.md
│       └── orchestrator/        orchestrator のディレクトリ
│           ├── CLAUDE.md        yoicks、書き直し: 入口のファイル
│           ├── rules.md         yoicks、書き直し: 同梱の規則
│           ├── local.md         あなた: この Home のためのあなたの規則
│           └── .claude/
│               ├── settings.json        yoicks、書き直し: エージェントビューを切る
│               └── settings.local.json  あなた: あなたの Claude Code の設定
└── removed/                     yoicks: 外した Home
    └── <name>-<時刻>/           Home 1 つのディレクトリ (そのまま)
```

yoicks が Home について持つものは、そのディレクトリ (0700) にあります。ほかの場所にあるのは、[`config.json`](#herdr-dir) の項目と `env.json` の環境変数だけです。
Home を外すと (Settings → **Homes** の **Take out of config…**)、そのディレクトリがやることリスト、セッション、規則ごと `removed/` に移ります。
要らなければそこで消し、戻すときは `homes/` に戻して同じ名前で Home を追加します。
ディレクトリの無い名前で追加した Home は、何も無いところから始まります。

`CLAUDE.md` は `rules.md` (同梱の規則) を、続けて `local.md` を読み込みます。
`.claude/settings.json` は Claude Code のエージェントビューを切るだけです (バックグラウンドのセッションを始めさせません)。
ブリッジが orchestrator のツールをコマンドラインで渡すので、権限は書いていません (古い yoicks がここに書いた許可リストは置き換わります)。
`local.md` は yoicks が一度だけ (コメントだけを書いて) 作り、そのあと自分からは書きません。Settings (⚙) → **Homes** で、その Home の **Rules** からアプリで編集でき、そこで保存したときだけ書きます ([Home から `local.md` を編集する](../guide/orchestrators#rules))。
それぞれの orchestrator は自分の `orchestrator/` ディレクトリで動きます。会話は、ほかのディレクトリと同じく、Claude Code が[アカウント](#claude-accounts)の `projects/` に残します。

古い yoicks は、これらを `~/.local/share/herdr-yoicks/orchestrators/<name>/` と[状態のディレクトリ](#state-dir) (`headless/`、`todos/`、`schedules/`、`backups/local-<name>.md/`) に置いていました。
ブリッジは最初の起動でこれらを元のまま状態のディレクトリの `backups/pre-homes-<時刻>/` に写してから、それぞれの Home のディレクトリに移します。Home が動くのを確かめたら、写しは消してかまいません。
`config.json` のどの Home のものでもないファイルは元の場所に残し、ブリッジのログにその名前を書きます。
会話は、orchestrator の古いディレクトリのプロジェクトディレクトリに残ります。Claude Code はそこで会話を見つけ、続きを書きます。
古い yoicks に戻すときは、ブリッジを止めてから、それぞれの Home のファイルを先に元の場所に戻します (`orchestrator/` を `orchestrators/<name>` に、`state/session.json` を `headless/<name>.json` に、というように)。古い yoicks はそこしか読まないので、戻さないと Home が規則もセッションも無い状態で始まります。

## プラグインの状態 {#state-dir}

```text
~/.local/state/herdr/plugins/y011d4.yoicks/
├── token                       yoicks: アクセストークン
├── bridge.log                  yoicks: ブリッジのログ
├── bridge.pid, bridge-run.pid  yoicks: ブリッジのプロセス ID
├── pane-profiles.json          yoicks: エージェントの起動プロファイル
├── agent-purposes.json         yoicks: ワーカーの目的の行
├── backups/config.json/        yoicks: 保存の前の config.json
├── backups/env.json/           yoicks: 保存の前の env.json
├── backups/pre-homes-<時刻>/   yoicks: Home のディレクトリに移したもの
└── canary.json                 claude-canary.sh: 最後の確認
```

どれも編集するものではありません。
`token` を消すと作り直します ([セキュリティモデル](./security))。

## Claude Code のアカウント {#claude-accounts}

```text
~/.claude/                      既定 (CLAUDE_CONFIG_DIR 未設定)
├── settings.json               あなた: アカウントの設定
└── projects/…/<session>.jsonl  Claude Code: トランスクリプト
~/.claude.json                  Claude Code: 既定のログイン
~/.config/claude/work/          別のアカウント: CLAUDE_CONFIG_DIR
├── settings.json               あなた
├── projects/…                  Claude Code
└── .claude.json                Claude Code
```

`work` は例です。
どの `CLAUDE_CONFIG_DIR` もアカウントで、yoicks はアカウントを `projects/` ディレクトリで見分けます。
yoicks はここのファイルを何も書きません。
Home を起動する前には、API 課金を断るために、アカウントの `settings.json`、orchestrator のディレクトリの 2 つ、管理された設定 (`/etc/claude-code/managed-settings.json`) を読みます。

## Codex のホーム {#codex-homes}

```text
~/.codex/                       既定 (CODEX_HOME 未設定)
├── auth.json                   Codex: 既定のログイン
├── config.toml                 あなた: その設定
└── hooks.json                  herdr: 状態フック
~/.config/codex/work/           別のアカウント用: CODEX_HOME
├── auth.json                   Codex: そのアカウントのログイン
├── config.toml                 あなた
└── hooks.json                  herdr: ここにも入れる
```

`work` は例です。
`CODEX_HOME` が指すディレクトリが Codex ホームで、アカウントの Codex ホームは、Home の `env` か `.envrc` に `CLAUDE_CONFIG_DIR` と並べて設定したものです ([Codex のワーカー](../guide/orchestrators#codex))。
yoicks はここのファイルを読みも書きもしません。
Codex のワーカーに `CODEX_HOME` を渡し、ワーカーのプロセスでそれを確認するだけです。

## あなたのリポジトリ {#repositories}

```text
~/src/work/                          リポジトリを置くディレクトリ (例)
├── .envrc                           あなた (direnv): アカウント
├── <repo>/                          ワーカーが動くリポジトリ
│   ├── .claude/settings.json        あなた: ワーカーの権限
│   ├── .claude/settings.local.json  あなた: 同じもので手元だけ
│   └── .git/hooks/                  あなた (yoicks は入れない)
└── <repo>-wt-<branch>/              yoicks (herdr 経由): worktree
```

`.envrc` は、この下すべてのアカウントを決めます。
たとえば `export CLAUDE_CONFIG_DIR=$HOME/.config/claude/work` です。
herdr は worktree に環境変数を渡せないので、新しい worktree のアカウントはこれで決まります。
`<branch>` の、英数字と `.`、`_`、`-` 以外の文字は `-` になります。

## systemd {#systemd}

```text
~/.config/systemd/user/
├── yoicks-claude-canary.service   確認を実行する
└── yoicks-claude-canary.timer     1 時間ごと (あなたが有効にしたら)
```

どちらも `sh scripts/claude-canary.sh install` が書きます。タイマーを有効にするまでは何も動きません。

## yoicks のチェックアウト {#checkout}

チェックアウトをプラグインとしてリンクしたときと、yoicks で作業するときだけのものです。

```text
herdr-yoicks/
├── bin/yoicks                plugin-build.sh: ソースからビルド
├── orchestrator/rules.md     yoicks: 同梱の規則
├── scripts/claude-canary.sh  yoicks: Claude Code の確認
├── .claude/settings.json     yoicks: redeploy.sh main を許可
└── .git/hooks/               あなた (リポジトリには含まれない)
```
