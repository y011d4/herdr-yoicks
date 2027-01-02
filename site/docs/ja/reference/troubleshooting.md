# 困ったとき

どの項目も、見えていることから始めます。当てはまるものが無ければ、[確かめること](#what-to-check) でブリッジ自身の
状態を、[既知の制限](#known-limitations) でまだ動かないことを確かめてください。

## つながらない {#connecting}

### スマホでアプリが開けない {#phone-cant-connect}

ブリッジは既定で `127.0.0.1` だけで待ち受けるので、スマホからは前段に経路 (リバースプロキシ、トンネル、VPN) が要り、
接続のリンクはその経路のアドレス (`public_url`。Tailscale のアドレスは設定しなくても検出します) でなければなりません。プレーンな VPN のアドレスなら、`host` もそれに
設定します。[スマホへの公開](../guide/phone) を参照してください。

### アプリがまたトークンを求める {#token}

リンクのトークンがブリッジのものと違います (401)。トークンを新しくした (state ディレクトリの `token` を消して再起動すると
新しくなります) か、リンクが途中で切れています。接続ペインの URL をもう一度開いてください ([はじめての Desk](../guide/start#open))。

### 通知が来ない、「ホーム画面に追加」が出ない {#notifications}

どちらもセキュアコンテキストが要ります。アプリを HTTPS で、PC なら `http://127.0.0.1` で開きます。そのうえで、その端末の
Settings → **General** → **Enable notifications** をオンにし、ブラウザで許可します ([通知](../guide/phone#notifications))。
アプリを閉じている間に届くのは ntfy (`notify_url`) だけです。

### 更新したあともスマホに古いアプリが出る {#old-app}

閉じて開き直してください。service worker が裏で新しい版を取得します。

### 接続ペインに URL だけが出て QR コードが出ない {#no-qr}

`qrencode` を入れてください。

## Desk {#desks}

### Start が断られる {#start-refused}

アプリが理由を出します。よくあるもの:

- `claude auth status says authMethod "…", subscription "…": headless runs only on a claude.ai subscription`:
  Desk のアカウントで、Claude Code に Claude のサブスクリプションでログインします (その `CLAUDE_CONFIG_DIR` で
  `claude auth status` を確かめます)。
- `<file>: a headless orchestrator never runs with an API key`: その設定ファイル (アカウントのもの、orchestrator の
  ディレクトリのもの、または managed のもの) が API キーか `apiKeyHelper` を設定しています。そこから外してください。
- `its desk.json's "billing" must be …` (`"command"`、`"tools"` も同じ): そのキーに書けない値が入っています。書ける形は
  [設定](./config#desk-run) にあります。直したらブリッジを再起動します。
- `an agent runs in its dir (pane …): end it first`: Desk のディレクトリで、herdr のペインのエージェントが動いています。
  終わらせてください (そのペインで `/exit`)。

Desk の環境変数には、API キーの課金になるものや、ホームディレクトリを動かすもの (`ANTHROPIC_*`、`CLAUDE_CODE_USE_*`、
`AWS_BEARER_TOKEN_BEDROCK`、`HOME`、`XDG_CONFIG_HOME`) を設定できません。`CLAUDE_CONFIG_DIR` は
`/` か `~/` から書きます (相対パスは `its CLAUDE_CONFIG_DIR is a relative path` で断ります)。[セキュリティモデル](./security) を参照してください。
ある Desk をわざとほかの課金で動かすには、[`"billing": "any"`](./config#desk-run) を書きます。

起動した Desk が `init: tools […], not […]; stopped` で止まるときは、使えるツールが `desk.json` の [`tools`](./config#desk-run) と違います。
コマンドが 1 つ足している、MCP サーバーが起動していない、名前が違う、のどれかです。
`its command doesn't run Claude Code on a Claude subscription` と出るときは、その [`command`](./config#desk-run) がキーかトークンを
持ち込んでいます。取り除くか、`"billing": "any"` を書きます。

### Desk が警告を出して勝手に止まった {#crashed}

落ちると起動し直しますが、10 分以内に 4 回目に落ちると、警告を出して止まったままになり、**Start**
(セッションを再開)、**Clear** (新しいセッション)、ブリッジの再起動 (動いていた Desk と同じく再開) のどれかまで動きません ([Desk](../guide/desk))。終わった理由は `bridge.log` にあります。

### Desk にエージェントが 1 つも並ばない、または足りない {#agents-missing}

Desk に並ぶのは、自分の Claude アカウントのエージェントだけです。アカウントは、プロセスの `CLAUDE_CONFIG_DIR` で見分けます
([Claude アカウントごとの Desk](../guide/orchestrators#accounts))。PC で左の列の **Other** に出るエージェントは、どの Desk も
持たないアカウントのものです。macOS では、どの Desk にも並びません ([既知の制限](#known-limitations))。

## ワーカー {#workers}

### ワーカーが断られる: このアカウントの下にない {#worker-account}

`refused: <dir> is not under this Claude account (its direnv CLAUDE_CONFIG_DIR differs)`: そのディレクトリの direnv が、
Desk とは別のアカウントになります。`CLAUDE_CONFIG_DIR` を設定しないディレクトリは既定のアカウントとみなします。
リポジトリの上の `.envrc` で Desk のアカウントを設定し、`direnv allow` してください
([Claude アカウントごとの Desk](../guide/orchestrators#accounts))。新しい worktree では、メッセージに `, or can't be read`
が付きます。そこの `.envrc` が読めて、許可されている必要があります。

### Codex のワーカーが断られる {#codex-refused}

アカウントの Codex ホームが要ります。どんなときに断られるか、どう用意するかは [Codex のワーカー](../guide/orchestrators#codex) にあります。

### 起動したばかりのワーカーが blocked になる {#worker-blocked}

Claude Code が、初めて開くフォルダを信頼するか (または起動時のほかの質問) を尋ねています。**Needs you** から開いて、
そのペインで答えてください。準備ができると orchestrator に伝わり (`[yoicks] <worker>: ready, task not sent`)、タスクが送られます。

## アプリ {#app}

### Claude のペインがチャットにならず、端末のまま {#no-chat}

チャットは、そのペインの Claude Code の transcript をこの PC で読みます。ここに無いもの (ほかのホストやコンテナのセッション)
や、ブリッジが見つけられない `CLAUDE_CONFIG_DIR` の下のもの ([既知の制限](#known-limitations)) は、端末の表示のままです。

## 確かめること {#what-to-check}

- `curl -s http://127.0.0.1:8390/healthz` が `{"ok":true,"herdrConnected":true}` を返すはずです。応答が
  なければブリッジが動いていません (起動して `bridge.log` を読んでください。[`autostart`](./config#autostart) を
  止めていなければ herdr と一緒に起動し、その出力はプラグインのログに載ります)。`"herdrConnected":false` なら、
  herdr のソケット (`$HERDR_SOCKET_PATH`、既定は `~/.config/herdr/herdr.sock`) につながっていません。
- `herdr plugin action invoke y011d4.yoicks.status` は、プラグインと herdr の版、herdr の protocol
  (確認済みでなければ警告つき)、herdr がプラグインに渡す PATH で見つかった任意のコマンドを表示します。
  出力は `herdr plugin log list --plugin y011d4.yoicks` の `stdout` で読めます。
- デタッチしたブリッジのログは state ディレクトリ (`~/.local/state/herdr/plugins/y011d4.yoicks`) の
  `bridge.log` です。動いている版、つながった herdr、エラーが出ます。トークンは書かれません (古いブリッジが
  書いた行のトークンも `start` が伏せます) が、パスやエージェントが出るので、ほかの人に見せないでください。

## 既知の制限 {#known-limitations}

- **macOS では Claude アカウントの確認ができません。** エージェントの Claude アカウントは Linux の
  `/proc` から読みます。macOS では、ペインのアカウントが要るコマンド (`overview`、`agent …`、
  `worktree remove`) は断られ、orchestrator の Desk にはエージェントが 1 つも並ばず (PC の左の列では、すべて **Other** に並びます)、
  **Clear** はアカウントを確かめずに起動し直し、CLI は自分の `CLAUDE_CONFIG_DIR` を呼び出し元のアカウントと
  みなします。
- **npm で入れた Claude Code** は `node` として動くので、`yoicks` はそれを呼び出し元のエージェントの
  Claude のプロセスと見分けられず、自分の `CLAUDE_CONFIG_DIR` で代わりにします。`yoicks` を実行するエージェントには
  Claude Code のネイティブインストーラーで入れたものを使ってください。
- **チャット表示の transcript** は `~/.claude/projects` と `~/.config/claude/<name>/projects` から探します。
  Linux では、ほかの `CLAUDE_CONFIG_DIR` を使うエージェントもプロセスの環境変数から見つけますが、
  macOS では見つけられず、そのペインは端末の表示のままになります。
