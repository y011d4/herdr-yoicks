# orchestrator のルールとアカウント

orchestrator は、あなたが話しかける Claude Code のエージェントです。
仕事をほかのエージェントに任せ、結果を報告します。
それぞれが自分のディレクトリを持つ Desk で ([ファイルとディレクトリ](../reference/files#desk-dirs))、アプリ (Settings → **Desks** の **+**) か手で足します。アプリを開くと、そのうちの 1 つの **Desk** が開きます。

## orchestrator のディレクトリ {#its-directory}


Desk ごとに、プラグインは orchestrator のディレクトリ `~/.local/share/herdr-yoicks/desks/<name>/orchestrator/` (`$XDG_DATA_HOME` があればその下) を持ちます ([Desk のディレクトリ](../reference/files#desk-dirs)のほかの部分は Yoicks が使います)。
ブリッジの起動時と、その orchestrator を起動するたびに、次のファイルを書きます:

- `CLAUDE.md` — orchestrator の名前を書き、下の 2 つのファイルを読み込みます。
- `rules.md` — プラグインに同梱の規則 ([`orchestrator/rules.md`](https://github.com/y011d4/herdr-yoicks/blob/main/orchestrator/rules.md)) です。
  ワーカーの起動、その後の追い方、報告、終わった後の片付けの方法を書いています。
- `local.md` — **あなたのもの**: この orchestrator だけの規則です (どのリポジトリを受け持つか、答える言語、調べもの用の安い起動プロファイル…)。
  無いときに一度だけ、コメントだけを書いて作られます。そのあと変えるのはあなただけです (エディターで、または [Desk から](#rules))。
- `.claude/settings.json` — Claude Code のエージェントビュー (`claude agents`、`--bg`、`/background`) を切ります。
  これで orchestrator はバックグラウンドのセッションを始められません。
  権限は書いていません (下を参照)。
  `.claude/settings.local.json` はあなたのものです。

ブリッジは、orchestrator をそのディレクトリで、ブリッジ自身の `claude -p` として、その環境変数 ([`env.json`](../reference/config#env-json)) を付けて動かします ([Desk](./desk))。
Claude アカウントはその環境変数の `CLAUDE_CONFIG_DIR` で、無ければ既定のアカウントです。
ディレクトリの上に direnv の `.envrc` があっても変わりません。
**Clear** (Desk の **⋮**) は、同じアカウントで、新しいセッションで起動し直します。

### Desk から `local.md` を編集する {#rules}

Settings (⚙) → **Desks** で、その Desk の **Rules** (止まっている Desk にもあります) を開くと、その orchestrator の規則が Settings の上に開きます (Back、✕、Escape で閉じるのはその画面だけです)。
`CLAUDE.md` が読み込む 2 つのファイルが、それぞれタブになっています。
**Your rules** は自分の `local.md` で、エディターとプレビュー (**Edit** / **Preview**) があり、**Save** でファイルに書きます。
**Built-in rules** は Yoicks に同梱の `rules.md` で、読むだけです。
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
  保存のたびに、置き換える前の版を[Desk のディレクトリ](../reference/files#desk-dirs)に残します (`backups/local.md/`、新しい 20 個)。
- **制限。** UTF-8 のテキストで、64 KB までです。
  シンボリックリンクの `local.md` (dotfiles へのリンクなど) は、表示も保存もしません。画面が読むのはこのファイルだけで、リンクの先は読みません。リンク先で編集してください。その変更は知らせもしません (次の起動で読まれます)。
  ディレクトリの外のファイルを読み込む行 (`@~/notes.md`、`@/…`、`@../…`) は、orchestrator では読み込まれません。Claude Code が承認を求めますが、`claude -p` では承認できないためです。そういう行があると画面が知らせます。
  秘密は書かないでください。この文は毎ターン送られます。

### `local.md` に書くこと {#local-md}

この Desk が何をするかを、あなたの言葉で書きます。同梱の規則はワーカーの動かし方を、あなたの規則はどこでどこまで
やるかを決めます。たとえば (パスとプロファイルは例です):

```markdown
- 受け持つリポジトリはこの 2 つ。ほかは始める前に聞くこと: ~/src/work/api、~/src/work/web
- 日本語で答えること。
- コードを変えない調べものには、起動プロファイル `claude-haiku` でワーカーを起動すること。
- ~/src/work/web でマージされたあとは、そこで `make test` が通れば、ワーカーが `make deploy` でデプロイしてよい。
  ほかの場所ではデプロイしないこと。
- ワーカーを同時に 4 つ以上動かす前に聞くこと。
```

ここで名前を挙げる起動プロファイルは、`config.json` の `launch_profiles` に要ります (たとえば
`"claude-haiku": { "argv": ["claude", "--model", "haiku"] }`。[設定](../reference/config))。同梱の規則は
デプロイを勧めません。orchestrator がマージのあとにデプロイするのは、あなたの規則がそう書いた場所だけです (上の 4 行目のように)。

## Claude アカウントごとの Desk {#accounts}

orchestrator が見て動かせるのは、自分の Claude アカウントのエージェントだけです ([何に触れられるか](#what-it-can-reach))。
仕事用と個人用の Desk を分けておけます。2 つ目のアカウントの Desk を作るには (`work` は例です):

1. そのアカウントに一度ログインします。`CLAUDE_CONFIG_DIR=~/.config/claude/work` で `claude` を起動し、そこでログインします。
2. Desk にそのアカウントを持たせます。その `env.json` の `CLAUDE_CONFIG_DIR` です ([Desk の環境変数](../reference/config#env-json))。
   アプリ (Settings → **Desks** で、その Desk の **Label, account and environment**。新しい Desk なら **+**) でも、手でも書けます:

   ```json
   { "CLAUDE_CONFIG_DIR": "~/.config/claude/work" }
   ```

   (`desks/work/env.json` に)。書かなければ既定のアカウントです。既定のアカウントは `CLAUDE_CONFIG_DIR` が無い状態のことで、`~/.claude` を
   設定すると、Claude Code は別のログインのファイルを読みます。新しい Desk やアカウントの変更は、ブリッジの再起動で
   反映されます。Settings がそれを知らせ、**Restart the bridge…** があります。
3. その Desk のリポジトリには、上のディレクトリの direnv の `.envrc` で同じアカウントを設定します。たとえば組織の
   ディレクトリごとに 1 つ:

   ```sh
   # ~/src/work/.envrc
   export CLAUDE_CONFIG_DIR=$HOME/.config/claude/work
   ```

   そこで `direnv allow` します。Desk が起動するワーカーは、新しいタブ (または worktree) で Desk のアカウントを受け取りますが、
   ディレクトリの direnv が別のアカウントになると断られます。`CLAUDE_CONFIG_DIR` を設定しないディレクトリは既定の
   アカウントとみなすので、direnv を入れている PC では、2 つ目のアカウントのリポジトリにこの `.envrc` が要ります
   (無ければ `refused: <dir> is not under this Claude account (its direnv CLAUDE_CONFIG_DIR differs)`)。
   新しい worktree は、direnv でアカウントが分からない場所でも断られます。`worktree remove` がそれで確かめるからです。
4. 確かめます。どの Desk にも、自分のアカウントのエージェントだけが並びます。PC で **Other** に出るエージェントは、
   どの Desk も持たないアカウントのものです。

### おすすめの Claude Code の設定 {#claude-settings}

ワーカーは herdr のペインで動き、あなたはスマホから見ているだけかもしれません。
そこで Claude Code が自分から出すダイアログは、だれも押さないキーを待ち続けます。
アカウントごとに、その `settings.json` (既定のアカウントは `~/.claude/settings.json`、ほかは `$CLAUDE_CONFIG_DIR/settings.json`) に、すでにある設定と合わせて次を書きます。
Yoicks はこれらのファイルに何も書きません。

```json
{
  "env": { "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY": "1" },
  "skipAutoPermissionPrompt": true,
  "permissions": { "defaultMode": "default" }
}
```

- `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY`: 「How is Claude doing this session?」のアンケートを出しません。Yoicks が起動するワーカーには Yoicks が渡すので、これは自分で起動するエージェントのためです。
- `skipAutoPermissionPrompt`: セッションが auto モードに入るときの、一度だけの案内を出しません。設定できるのはアカウントの設定 (または管理された設定) だけで、リポジトリの設定ではできません。
- `permissions.defaultMode`: どのセッションも始めるモードを、あなたが決めます (`default` は編集とコマンドの前に確認します。ほかに `acceptEdits`、`auto` など)。書かないと、Claude Code がログインによっては自分で auto モードで始め、ダイアログでそれを知らせることがあります。

orchestrator はどちらでも影響を受けません。Desk はヘッドレスで、自分の権限モードで動きます。

## Codex のワーカー {#codex}

`codex` の起動プロファイル (`argv[0]` が `codex` のプロファイル) で起動したワーカーは、**Codex ホーム** のログインを使います。
Codex ホームは `CODEX_HOME` で、既定は `~/.codex` です。
これが 1 つだけだと、どの Desk の Codex ワーカーも同じ ChatGPT のログインを使い、仕事のリポジトリのコードが個人のアカウントに送られます。
そこで、Claude アカウントごとに Codex ホームを持たせます。`CLAUDE_CONFIG_DIR` と並べて設定した `CODEX_HOME` がそれです。

- Desk の環境変数 ([`env.json`](../reference/config#env-json)。絶対パスで、先頭の `~` は展開します)。ワーカーの新しいタブ、ワークスペース、worktree に渡します。
- 起動先のディレクトリに効く direnv の `.envrc`。

Desk の設定があればそれを、無ければディレクトリの設定を使います。
次の場合、Codex のワーカーは何も起動せずに断ります。

- Desk が既定の Claude アカウントではなく、どちらにも Codex ホームが無い。
  このまま起動すると、だれも指定していないのに、既定のアカウントのログインである `~/.codex` で動きます。
  それでも `~/.codex` を使うなら、`"CODEX_HOME": "~/.codex"` と書いて指定します。
  既定のアカウントの Desk は、設定が無ければこれまでどおり `~/.codex` を使います。
- ディレクトリの `.envrc` が、Desk のものとは別の Codex ホームを指定している。

起動したあとは、Claude アカウントと同じように、プロセスが実際に使っている Codex ホームを確認します。
別のものなら、また止めます (新しい worktree は残します)。
**Clear** は、元のエージェントの Codex ホームを引き継ぎます。
Codex のワーカーをどの Desk に並べるかは、ほかのエージェントと同じく `CLAUDE_CONFIG_DIR` で決まります。
ほかの種類のワーカーの新しいタブにも、Desk の `CODEX_HOME` を渡します (確認はしません)。ワーカーが自分で動かす `codex` (レビュー用のツールなど) も、そのログインで動きます。

アカウントに Codex ホームを用意する手順です (`work` は例です)。

```sh
mkdir -p ~/.config/codex/work   # 無いディレクトリの CODEX_HOME を Codex は断る
CODEX_HOME=~/.config/codex/work codex login                      # そのアカウントでログイン
CODEX_HOME=~/.config/codex/work herdr integration install codex  # herdr の状態フック
```

そのうえで、Desk の `env` に `CLAUDE_CONFIG_DIR` と並べて `"CODEX_HOME": "~/.config/codex/work"` を書き (ブリッジを再起動します)、
そのアカウントのリポジトリに効く `.envrc` に `export CODEX_HOME=$HOME/.config/codex/work` を足して `direnv allow` します。
新しい Codex ホームには `~/.codex/config.toml` の設定がありません。同じ設定にするならコピーします。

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

orchestrator がワーカーに送るもの (`agent_prompt` と `agent_start` の最初の仕事) は、メッセージとしてだけ届きます。
制御文字は取り除かれます (改行とタブは残ります)。
`!` で始まるもの (Claude Code はシェルのコマンドとして実行します) と、`/exit` 以外の `/` で始まるもの (スラッシュコマンド) は断られ、orchestrator にはその理由が伝わります。

また、Claude アカウントの設定ディレクトリ (自分のもの、既定の `~/.claude`、どの Desk の `CLAUDE_CONFIG_DIR` も)、Codex ホーム (`~/.codex`、どの Desk の `CODEX_HOME` も)、Yoicks 自身の設定・状態・データのディレクトリの中や、それより上のディレクトリでは、ワーカーを起動しません。
`outside_repo` に何が書いてあっても同じです。
そのようなディレクトリの中か上にあるリポジトリの、新しい worktree も作りません。
ワーカーのシェルと、ワーカーが尋ねるフォルダーの信頼の確認が、そのアカウントのログインやセッションに届いてしまうからです。
パスはシンボリックリンクをたどった先で比べ、ワーカーは確かめたそのディレクトリで開きます。
断るときに、どのディレクトリに当たったかは伝えません。

### Claude Code の次の入力の候補 {#prompt-suggestions}

Claude Code は、ターンの後で、次に送りそうな入力をワーカーの空の入力欄に薄い色で出すことがあります。
画面をテキストとして読むと入力済みの文字と見分けがつかないので、orchestrator があなたの指示と取り違えるおそれがあります。
Yoicks は、自分が起動するワーカーではこの候補を止めます。
ワーカーのために開くシェル (新しいタブ、ワークスペース、worktree と、Clear の新しいペイン) に `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false` を渡します。これは Claude Code の `promptSuggestionEnabled` の設定より優先されます。
Yoicks が起動していないエージェントのために、orchestrator がワーカーの画面を読むとき (`agent_read`、`overview`) は、入力欄の薄い色の文字を除きます。入力済みの文字と、画面のほかの部分はそのままです。
設定は要りません。

このシェルには `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1` も渡します。
Claude Code の「How is Claude doing this session?」というアンケートは、ペインで答えを待ちますが、スマホで見ているだけでは答える人がいません。
自分で起動するエージェントでは、アカウントの設定で止めてください ([おすすめの Claude Code の設定](#claude-settings))。

### Claude Code の自動メモリー {#auto-memory}

Claude Code の[自動メモリー (auto memory)](https://code.claude.com/docs/en/memory) は、Claude Code が自分のために書き、後のセッションで読み込むメモです。アカウントの設定ディレクトリ (`projects/<project>/memory/`) に置かれます。
Yoicks は、自分が起動する Claude Code では、どのアカウントでもこれを止めます。
ワーカーのために開くシェル (上と同じ) と、各 Desk の環境に `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` を渡します。
CLAUDE.md は今までどおり読み込まれ、Desk の規則も読み込まれます。
Desk の [`env.json`](../reference/config#env-json) がこの変数を自分で決めていれば、その値を使います (`0` にすると、その Desk では自動メモリーが動きます)。
