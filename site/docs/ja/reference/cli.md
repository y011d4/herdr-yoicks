# `yoicks` のコマンド

## ブリッジの管理 {#managing-the-bridge}

プラグインは 3 つのワークスペースアクション、2 つのペイン、起動フックを公開しています:

| エントリポイント | 種別 | 内容 |
| --- | --- | --- |
| `[[startup]]` | hook | herdr のサーバーが起動するたびに `start` を実行 (ブリッジが動いていれば何もしない。[`"autostart": false`](./config#autostart) なら何もしない) |
| `y011d4.yoicks.start` | action | ブリッジをデタッチしたデーモンとして起動 |
| `y011d4.yoicks.stop` | action | 動作中のブリッジを停止 |
| `y011d4.yoicks.status` | action | 動作状況、URL (トークンなし)、プラグインと herdr の版、見つかった任意のコマンドを表示 |
| `server` | pane | ブリッジを可視ペインで起動 (フォアグラウンド。URL はここに表示。トークンは含まない) |
| `connect` | pane | 接続用の QR / URL をオーバーレイ表示 |

アクションは `herdr plugin action invoke <id>` で実行し、ペインは
`herdr plugin pane open --plugin y011d4.yoicks --entrypoint <id>` で開きます。デタッチした
デーモンとフォアグラウンドの `server` ペインは排他です — どちらか一方だけを起動してください。

## キーバインド (任意) {#keybinding}

```toml
# ~/.config/herdr/config.toml
[[keys.command]]
key = "prefix+m"
type = "plugin_action"
command = "y011d4.yoicks.status"
description = "yoicks bridge status"
```

## Desk 専用のトークン {#desk-token}

`yoicks desk-token <desk> <file>` は、ブリッジの API のうちその Desk の部分だけに届く新しいトークン
([セキュリティ](./security#desk-token)) を `file` (モード 0600) に書き、書いた先だけを表示します。その Desk 用に前に作ったトークンは
使えなくなります。`yoicks desk-token <desk> --revoke` で、どのトークンも使えなくなります。どちらも再起動は要りません。
無い Desk や、Yoicks 自身の state や data のディレクトリの中の `file` を指定すると終了コード 1 です。

## エージェント向けのコマンド {#agents}

次のコマンド (プラグインの `bin/yoicks`) は、どのエージェントでも使えます。
herdr のペインの Claude Code のセッションは、これでほかのエージェントを動かせます。
どのコマンドも、呼び出し元の Claude アカウントの外には触れません ([orchestrator](../guide/orchestrators#what-it-can-reach) を参照)。
orchestrator は同じものをツールとして持っています。
最後の `todo-status` は、スケジュールの確認のためのものです。Desk のやることリスト (あなたのファイル) を読みます。

- `overview` — このアカウントのほかのエージェントを、読み取り専用のテキストでまとめます (場所、起動ディレクトリ、ステータス、最後の依頼、最後の返答、実行中のツール呼び出し)。画面を見せるときは、Claude Code の薄い色の[次の入力の候補](../guide/orchestrators#prompt-suggestions)を除きます。
- `agent get|read|prompt|wait <target> [flags]` — そのエージェントに対して `herdr agent …` を実行します。
  ほかのアカウントのエージェントには断ります。
  出力とフラグは herdr のものです。`read` は薄い色の次の入力の候補も入力済みのように見せます (`agent_read` のツールは除きます)。
- `agent start <name> --cwd <dir> [--profile <launch profile>] [--worktree <branch> [--base <ref>] | --outside-repo <why>]` —
  `launch_profiles` のエージェントを呼び出し元のアカウントで起動します。
  起動先は、すでに `dir` にあるワークスペースの新しいタブです (無ければ新しいワークスペース)。
  `dir` は存在するディレクトリでなければならず、エージェントはシンボリックリンクをたどった先で開きます。
  `dir` は git のチェックアウトの中、つまり作業するリポジトリでなければなりません。
  差分や PR をそこでレビューできるようにするためです。
  リポジトリより上のフォルダーでは断ります。
  どのリポジトリにも結びつかない作業 (ちょっとした調べもの) は、`--outside-repo` に理由を書きます (`agent_start` ツールでは `outside_repo`)。
  理由が何であっても、Claude アカウントの設定ディレクトリ、Codex ホーム、Yoicks 自身のディレクトリの中やそれより上では断ります ([何に触れられるか](../guide/orchestrators#what-it-can-reach))。
  これらのディレクトリは呼び出し元の `claude` プロセスの環境変数からも求めるので、コマンドラインで変数を指定しても外れません。
  direnv の `.envrc` がほかのアカウントを指定している場所では断ります。
  `--worktree` を付けると、そこにあるリポジトリの新しい worktree で起動します。worktree はリポジトリの隣に作られます (`<repo>-wt-<branch>`)。
  worktree のシェルにも、新しいタブと同じく呼び出し側のアカウントを渡します。
  新しい worktree は、direnv でディレクトリのアカウントが分からない場所でも断ります。`worktree remove` がそれで確かめるからです。
  起動したエージェントのアカウントは確認され、合わなければまた止めます。
  そのとき、新しい worktree は残します。エージェントがすでに書き込んだかもしれないからです。
  `codex` のプロファイルのワーカーには、アカウントの Codex ホームも必要です (呼び出し側の `CODEX_HOME`、無ければディレクトリの `.envrc`)。[Codex のワーカー](../guide/orchestrators#codex) を参照してください。
  エージェントが終了し (`/exit` でも、自分から終わっても)、シェルで何も動いていない状態が 10 分続くと、ブリッジはそのエージェントのために開いたタブを閉じます (そのタブのシェルには `YOICKS_WORKER=1` の印があります。[終わったペインを閉じる](../guide/app#auto-close))。
  そのため、終わったワーカーが idle のシェルを残すことはありません。worktree のタブは `worktree remove` で一緒に閉じます。
  新しいタブ (と worktree) のシェルには `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false` と `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1` も渡します ([理由](../guide/orchestrators#prompt-suggestions))。
- `worktree remove <checkout path>` — 終わったワーカーのリンクされた worktree とそのブランチを消します。
  消すのは、そこにエージェントが残っておらず、コミットされていないファイルも追跡されていないファイルもなく、ブランチがマージ済み (`origin/HEAD` の祖先、または squash merge の場合は `gh` で調べたマージ済みの PR の head) のときだけです。
  detached HEAD のまま残った worktree (デプロイしたものをチェックアウトしたワーカーの worktree) は、そのコミットが `origin/HEAD` にあれば消します。
  ディレクトリの名前が示すブランチ (`<repo>-wt-<branch>`。reflog でも、そのブランチから始まったことがわかるもの) は、そのブランチもマージ済みのときだけ消します。
  そうでなければブランチは残し、答えにそう書きます。
  worktree にシェルが残っていても、削除は妨げられません。herdr がそのワークスペースを閉じます。
- `todo-status <desk>` — その Desk のやることリストのうち、古くなったかもしれない項目だけを 1 行ずつ出力します (ほかは何も出しません)。
  github.com の PR のリンクが付いた項目は `MERGED|CLOSED|UNREADABLE <url> (to-do <id>, worker <name>)` (`UNREADABLE` は、その PR が無いか、
  あなたの `gh` のログインでは読めないもの)、いまマージできないあいだは `OPEN <url>: <理由> (to-do <id>, …)` (`draft`、`changes requested`、
  `conflicts`、`CI failing`)。ワーカーがあり PR のリンクが無い項目は、その名前のエージェントが Desk の Claude アカウントで動いていなければ
  `ENDED (to-do <id>, worker <name>)`。PR は全部を `gh` 経由で GitHub に 1 回で、ワーカーは herdr に問い合わせ、何も変えません。
  `gh` や herdr の失敗、読めないリスト、`config.json` に無い Desk は終了コード 1 です。
  [To-do watch](../guide/schedules#todo-watch) テンプレートの確認がこれを動かします。確認は短い `#!/bin/sh` のスクリプトで、
  ここに書いたことをコメントで述べています。
