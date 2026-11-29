# orchestrator

orchestrator は、あなたが話しかける Claude Code のエージェントです。
仕事をほかのエージェントに任せ、結果を報告します。
[設定](../reference/config)の `orchestrators` に並べておくと、アプリを開いたときにそのうちの 1 つの **Home** が開きます。

## orchestrator のディレクトリ {#its-directory}


`orchestrators` の各項目について、プラグインはディレクトリ `~/.local/share/herdr-yoicks/orchestrators/<name>/` (`$XDG_DATA_HOME` があればその下) を持ちます。
ブリッジの起動時と、その orchestrator を起動するたびに、次のファイルを書きます:

- `CLAUDE.md` — orchestrator の名前を書き、下の 2 つのファイルを読み込みます。
- `rules.md` — プラグインに同梱の規則 ([`orchestrator/rules.md`](https://github.com/y011d4/herdr-yoicks/blob/main/orchestrator/rules.md)) です。
  ワーカーの起動、その後の追い方、報告、終わった後の片付けの方法を書いています。
- `local.md` — **あなたのもの**: この orchestrator だけの規則です (どのリポジトリを受け持つか、答える言語、調べもの用の安い起動プロファイル…)。
  無いときに一度だけ、コメントだけを書いて作られます。そのあと変えるのはあなただけです (エディターで、または [Home から](#rules))。
- `.claude/settings.json` — Claude Code のエージェントビュー (`claude agents`、`--bg`、`/background`) を切ります。
  これで orchestrator はバックグラウンドのセッションを始められません。
  権限は書いていません (下を参照)。
  `.claude/settings.local.json` はあなたのものです。

ブリッジは、orchestrator をそのディレクトリで、ブリッジ自身の `claude -p` として、その環境変数 ([`env.json`](../reference/config#env-json)) を付けて動かします ([Home の動き方](./headless))。
Claude アカウントはその環境変数の `CLAUDE_CONFIG_DIR` で、無ければ既定のアカウントです。
ディレクトリの上に direnv の `.envrc` があっても変わりません。
**Clear** (Home の **⋮**) は、同じアカウントで、新しいセッションで起動し直します。

### Home から `local.md` を編集する {#rules}

Settings (⚙) → **Homes** で、その Home の **Rules** (止まっている Home にもあります) を開くと、その orchestrator の規則が Settings の上に開きます (Back、✕、Escape で閉じるのはその画面だけです)。
`CLAUDE.md` が読み込む 2 つのファイルが、それぞれタブになっています。
**Your rules** は自分の `local.md` で、エディターとプレビュー (**Edit** / **Preview**) があり、**Save** でファイルに書きます。
**Built-in rules** は yoicks に同梱の `rules.md` で、読むだけです。
orchestrator は同梱の規則を先に、そのあと自分の規則を読みます。
このディレクトリのほかのファイルは、ここからは読めず、変えられません。

- **いつ効くか。** Claude Code は orchestrator の起動時に規則を読みます。再開したセッションでも同じです。
  動いている orchestrator は、読んだときの規則のまま動き続けます。入力した文を保存すると、そのことを画面が知らせ、**Reload now** が出ます (**Rules** の行には `not read yet` と出て、**⋮** の **Reload rules** も同じです)。
  押すと、同じセッションで起動し直します (会話と、追っているワーカーはそのまま続きます。ブリッジの再起動のあとと同じです)。
  ターンの合間だけです。動いている間や質問を待っている間はボタンが押せません (ターンが終わった直後に押すと、そのターンの後ろで待っていたメッセージのために、0.5 秒待ってから起動し直します)。
  押さなければ、次の Start か Clear、またはブリッジの次の再起動で読まれます。
  PC で `local.md` を編集した場合も、1 分以内に同じように知らせます (画面に保存していない文が無く、どちらを残すかの問いも出ていないとき)。
- **2 か所で編集したとき。** 保存がファイルを置き換えるのは、画面が読んだときのままのときだけです。ブリッジは置き換える直前にファイルをもう一度見ます (その確認と置き換えの間の一瞬に、ほかのプログラムが書いた変更だけは見えません)。
  その後にファイルが変わっていたら (PC のエディター、別のスマホ)、どちらを残すかを尋ねます。自分の文か、PC 側かです。
  PC 側は、入力した文をクリップボードに写してから読み込みます。ブラウザーが写せないとき (HTTP のページにはクリップボードがありません) は、そう知らせ、あなたが自分で捨てるまで入力した文を残します。
- **下書きとバックアップ。** 入力した文は保存するまで端末 (ブラウザーのストレージ。使えるとき) に残るので、画面を閉じても、接続が切れても消えません。保存の途中に入力した文も残ります。
  保存のたびに、置き換える前の版を[状態のディレクトリ](../reference/built-in-vs-configured#state-dir)に残します (`backups/local-<name>.md/`、新しい 20 個)。
- **制限。** UTF-8 のテキストで、64 KB までです。
  シンボリックリンクの `local.md` (dotfiles へのリンクなど) は、表示も保存もしません。画面が読むのはこのファイルだけで、リンクの先は読みません。リンク先で編集してください。その変更は知らせもしません (次の起動で読まれます)。
  ディレクトリの外のファイルを読み込む行 (`@~/notes.md`、`@/…`、`@../…`) は、orchestrator では読み込まれません。Claude Code が承認を求めますが、`claude -p` では承認できないためです。そういう行があると画面が知らせます。
  秘密は書かないでください。この文は毎ターン送られます。

## Codex のワーカー {#codex}

`codex` の起動プロファイル (`argv[0]` が `codex` のプロファイル) で起動したワーカーは、**Codex ホーム** のログインを使います。
Codex ホームは `CODEX_HOME` で、既定は `~/.codex` です。
これが 1 つだけだと、どの Home の Codex ワーカーも同じ ChatGPT のログインを使い、仕事のリポジトリのコードが個人のアカウントに送られます。
そこで、Claude アカウントごとに Codex ホームを持たせます。`CLAUDE_CONFIG_DIR` と並べて設定した `CODEX_HOME` がそれです。

- Home の環境変数 ([`env.json`](../reference/config#env-json)。絶対パスで、先頭の `~` は展開します)。ワーカーの新しいタブやワークスペースに渡します。
- 起動先のディレクトリに効く direnv の `.envrc`。herdr は worktree に環境変数を渡せないので、新しい worktree にはここからしか渡りません。

Home の設定があればそれを、無ければディレクトリの設定を使います。
次の場合、Codex のワーカーは何も起動せずに断ります。

- Home が既定の Claude アカウントではなく、どちらにも Codex ホームが無い。
  このまま起動すると、だれも指定していないのに、既定のアカウントのログインである `~/.codex` で動きます。
  それでも `~/.codex` を使うなら、`"CODEX_HOME": "~/.codex"` と書いて指定します。
  既定のアカウントの Home は、設定が無ければこれまでどおり `~/.codex` を使います。
- ディレクトリの `.envrc` が、Home のものとは別の Codex ホームを指定している。
- 新しい worktree で起動するのに、そこの `.envrc` が Home の Codex ホームを指定していない、または読めない。

起動したあとは、Claude アカウントと同じように、プロセスが実際に使っている Codex ホームを確認します。
別のものなら、また止めます (新しい worktree は残します)。
**Clear** は、元のエージェントの Codex ホームを引き継ぎます。
Codex のワーカーをどの Home に並べるかは、ほかのエージェントと同じく `CLAUDE_CONFIG_DIR` で決まります。
ほかの種類のワーカーの新しいタブにも、Home の `CODEX_HOME` を渡します (確認はしません)。ワーカーが自分で動かす `codex` (レビュー用のツールなど) も、そのログインで動きます。

アカウントに Codex ホームを用意する手順です (`work` は例です)。

```sh
mkdir -p ~/.config/codex/work   # 無いディレクトリの CODEX_HOME を Codex は断る
CODEX_HOME=~/.config/codex/work codex login                      # そのアカウントでログイン
CODEX_HOME=~/.config/codex/work herdr integration install codex  # herdr の状態フック
```

そのうえで、Home の `env` に `CLAUDE_CONFIG_DIR` と並べて `"CODEX_HOME": "~/.config/codex/work"` を書き (ブリッジを再起動します)、
そのアカウントのリポジトリに効く `.envrc` に `export CODEX_HOME=$HOME/.config/codex/work` を足して `direnv allow` します。
新しい Codex ホームには `~/.codex/config.toml` の設定がありません。同じ設定にするならコピーします。

## 環境変数とワーカー {#home-env}

Home が `agent_start` で起動するワーカーは、その Home の環境変数 ([`env.json`](../reference/config#env-json)) を新しいタブかワークスペースで受け取ります。
yoicks が自分で設定するもの (アカウントの `CLAUDE_CONFIG_DIR` と Codex ホーム。確かめ方はこれまでどおりです) が優先で、
Home の名前の `YOICKS_HOME` も付きます。受け取らないのは次のワーカーです。

- 新しい worktree のワーカー。herdr は worktree に環境変数を渡せません (アカウントもそこでは direnv から決まります)。
- シェルやほかのエージェントから `yoicks agent start` で起動したワーカー。このコマンドが知っているのは呼び出し元のアカウントで、Home ではありません。

**Clear** では、前のエージェントに `YOICKS_HOME` があり、その Home が同じアカウントなら、その時点の Home の環境変数を新しいエージェントにもう一度渡します (`/proc` から読むので Linux だけです)。
値はアプリにも、API にも、ログにも、ツールの答えにも出ません。ワーカーはほかと同じエージェントなので、自分の環境変数を読んで表示できます。
Home には、そのワーカーに見えてかまわないものだけを入れてください。

## 何に触れられるか {#what-it-can-reach}

orchestrator は、ワーカーを yoicks のツールだけで動かします。
このツールは、その orchestrator 自身の Claude アカウントの外には触れません。
アカウントとは、エージェントのプロセスの `CLAUDE_CONFIG_DIR` (既定は `~/.claude`) のことです。
アカウントが違うもの、またはアカウントがわからないものは、隠されるか断られます。
ツールは [`yoicks` のコマンド](../reference/cli) から `agent wait` を除いたものです (仕事を送ったワーカーが終わるか答えを待つと、`[yoicks]` のメッセージで起こされます)。ほかにやることリストのための `todo` があります。

ブリッジはコマンドラインで、これらのツールと AskUserQuestion だけを渡します。
シェルも、herdr の CLI も、ファイルを扱うツールもありません。
ほかの権限は尋ねずに断り、ディレクトリの設定で足すこともできません。
ワーカー自体は普通のエージェントで、権限はいつもどおりあなたに確認します。
この境界は、それぞれの orchestrator、つまりそれぞれのアカウントが何を見られるかについてのものです。
