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
  一度だけ空で作られ、上書きされることはありません。
- `.claude/settings.json` — Claude Code のエージェントビュー (`claude agents`、`--bg`、`/background`) を切ります。
  これで orchestrator はバックグラウンドのセッションを始められません。
  権限は書いていません (下を参照)。
  `.claude/settings.local.json` はあなたのものです。

ブリッジは、orchestrator をそのディレクトリで、ブリッジ自身の `claude -p` として、その `env` を付けて動かします ([Home の動き方](./headless))。
Claude アカウントは `env` が指定する `CLAUDE_CONFIG_DIR` で、無ければ既定のアカウントです。
ディレクトリの上に direnv の `.envrc` があっても変わりません。
**Clear** (Home の **⋮**) は、同じアカウントで、新しいセッションで起動し直します。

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
