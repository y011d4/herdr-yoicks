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
- `.claude/settings.json` — orchestrator の権限です (下を参照)。
- `local.md` — **あなたのもの**: この orchestrator だけの規則です (どのリポジトリを受け持つか、答える言語、調べもの用の安い起動プロファイル…)。
  一度だけ空で作られ、上書きされることはありません。
  あなた自身の権限には `.claude/settings.local.json` を使ってください。

orchestrator は、そのディレクトリで開く新しい herdr のワークスペースで、その `env` を付けて起動します。
続いてプラグインは、`env` が指定する Claude アカウントで起動したことを確かめ、違えば止めます。
direnv のようなディレクトリごとの道具は要りません。
**Clear** (エージェントのメニュー) は、同じアカウントで起動し直します。

## 何に触れられるか {#what-it-can-reach}

orchestrator は、ワーカーを `yoicks` だけで動かします。
`yoicks` は、その orchestrator 自身の Claude アカウントの外には触れません。
アカウントとは、エージェントのプロセスの `CLAUDE_CONFIG_DIR` (既定は `~/.claude`) のことです。
アカウントが違うもの、またはアカウントがわからないものは、隠されるか断られます。
コマンドの一覧は [`yoicks` のコマンド](../reference/cli) にあります。

プラグインが書く `.claude/settings.json` は、orchestrator をこれらのコマンドに絞ります。
`"defaultMode": "dontAsk"` (許可されていないものは尋ねずに断る) にし、これらのコマンドだけを許可し、herdr の CLI とほかのアカウントの transcript を拒否します。
`dontAsk` でも読み取り専用のコマンドは動きますが、よく使う読み取りのコマンド (`cat`、`ls`、`grep`、`git -C`…) は、orchestrator のディレクトリの外のパスに対してはもともと断ります。
Claude Code 2.1.322 の時点では `tree`、`du`、`fd`/`fdfind`、`lsof` は通るので、これらも拒否しています。
存在の確認 (`test -e`、`realpath`) には今も答えが返ります。
(Claude Code の `blockReadsOutsideWorkingDirectories` は使いません。
これを使うと `yoicks` 自体も断られます。`yoicks` のパスや `--cwd`/worktree のパスはディレクトリの外にあり、どの許可の規則でもこれは外せません。)
ワーカー自体は普通のエージェントで、権限はいつもどおりあなたに確認します。
この境界は、それぞれの orchestrator、つまりそれぞれのアカウントが何を見られるかについてのものです。

## ヘッドレス {#headless}

orchestrator は、ペインを持たずに、ブリッジ自身の `claude -p` として動かすこともできます。
[ヘッドレスの orchestrator](./headless) を参照してください。

## Codex のワーカー {#codex}

`codex` の起動プロファイル (`argv[0]` が `codex` のプロファイル) で起動したワーカーは、**Codex ホーム** のログインを使います。
Codex ホームは `CODEX_HOME` で、既定は `~/.codex` です。
これが 1 つだけだと、どの Home の Codex ワーカーも同じ ChatGPT のログインを使い、仕事のリポジトリのコードが個人のアカウントに送られます。
そこで、Claude アカウントごとに Codex ホームを持たせます。`CLAUDE_CONFIG_DIR` と並べて設定した `CODEX_HOME` がそれです。

- Home の `env` (`config.json`。絶対パスで、先頭の `~` は展開します)。ワーカーの新しいタブやワークスペースに渡します。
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
