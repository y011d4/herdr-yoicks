# 開発とリリース

ローカルで開発する場合は、作業ツリーを clone して **link** します。最初のリリースまでは
[インストール](./guide/install#setup)も同じ形です — `herdr plugin link` は herdr にあなたのチェックアウトを指させるので、編集が
そのまま反映されます:

ソースからのビルドには、Go (`go.mod` の版) と、web UI の Vite によるビルドと Vitest のテストのための
Node.js 26.x (`package.json` の `engines`。CI もこれを使います) と、`package.json` の `packageManager` が決める版の
[pnpm](https://pnpm.io/) が要ります。手元の pnpm は版を問わず自分でその版に切り替わり、Corepack のもの
(`corepack enable pnpm`。Node.js 25 以降は Corepack を同梱しないので `npm install -g corepack`) も同じです。
どちらもなければ `scripts/plugin-build.sh` が Node.js に付いてくる `npx` でその版を動かすので、ビルドだけなら
Node.js があれば足ります。下の `pnpm` コマンドにはそのとき pnpm のインストール (`npm install -g pnpm`) が要ります。

```bash
git clone https://github.com/y011d4/herdr-yoicks
cd herdr-yoicks
sh scripts/plugin-build.sh          # web UI、続いて bin/yoicks (Go)。このチェックアウトから
herdr plugin link "$(pwd)"
```

bridge と CLI は Go (`cmd/yoicks`、`internal/`。サーバーは `internal/app`、コマンドは `internal/cli`) です。
PWA は `web/src/` の TypeScript と React で (`main.tsx` がシェルの `app/App.tsx` を起動します)、Vite で `web/dist` に
ビルドされ、バイナリに埋め込まれます。

```bash
sh scripts/plugin-build.sh          # 変更後に再ビルド。web の変更も (バイナリが web UI を埋め込むため)
go test ./...                       # Go のテスト
pnpm test                           # web UI のテスト (Vitest)
pnpm test --coverage                # 同じテストを、ソースファイルごとのカバレッジ付きで (web/coverage/)
pnpm run check:tests                # テストの型チェック (Vitest は型を見ずに実行します)
pnpm exec biome check --write       # フォーマット、import の並べ替え、lint (Biome)。安全な修正は適用されます。コミット前に。エラーがあると CI は失敗します
./bin/yoicks run                    # ライブの herdr に対しフォアグラウンドで実行 (config は「設定 (config)」のページを参照)
YOICKS_DEV_BRIDGE=http://127.0.0.1:8390 pnpm run dev  # ソースの web UI を :5174 で (ホットリロード)。
                                    # /api と /ws は動いているブリッジへ中継。#token=<そのトークン> で開く
```

> 開発用に bridge を直接実行する場合 (`./bin/yoicks run`)、`config.json` が読み込まれるのは
> `HERDR_PLUGIN_CONFIG_DIR` が config ディレクトリを指しているときだけです
> (`HERDR_PLUGIN_CONFIG_DIR="$(herdr plugin config-dir y011d4.yoicks)" ./bin/yoicks run`)。herdr はプラグインの
> アクションやペインに対してこれを自動設定するため、herdr 経由で起動する分にはそのまま動作します。

herdr は link したプラグインの build コマンドを実行**しません** (`herdr plugin link` でも、link したものを
飛ばす `herdr plugin update` でも) — 編集後は `sh scripts/plugin-build.sh` で再ビルドしてください
(`herdr plugin link` の再実行は `herdr-plugin.toml` を変更したときだけ)。これは常にチェックアウトをそのまま
ビルドします。`sh scripts/plugin-build.sh release` は、インストールのときと同じく、`herdr-plugin.toml` の版の
リリースのバイナリを取得します。

link したチェックアウトの新しいコミットを動いているブリッジに出すときや、前のコミットに戻すときは、
そのチェックアウトで次を実行します:

```bash
sh scripts/redeploy.sh main         # main を origin/main に fast-forward し、ビルドして再起動
sh scripts/redeploy.sh <commit>     # 前のコミットに同じことをする (detached)
```

ブリッジを動かしたまま、専用の git worktree で先にビルドします (チェックアウトと動いているバイナリは stop まで
そのままです)。そのため、ビルドできないコミットでは何も止まりません。続いて stop の直前に、作業中、質問の答え待ち、
compact 中、起こされる直前の Desk がなくなるまで待ちます。再起動はそのターンを途中で切ってしまうためです。5 分待っても
空かなければ、何も止めずにやめます (`sh scripts/redeploy.sh --force main` は待ちません。
中断された Desk は再開し、中断されたことを伝えられます)。stop と start のアクションと `/healthz` を待ち、そのあと
Settings → App version に出るはずの `BUILD` と `CACHE` を表示します。変更の残ったツリー、ほかの redeploy の実行中、
`herdr-plugin.toml` が変わる切り替えは、何も止めずに断ります (herdr は link した manifest をキャッシュするため。
`herdr plugin link` を含む手作業の手順を表示します)。`main` では、出すコミットの CI (GitHub Actions、`gh` で確認) が
通るまで出しません。実行中ならその終わりを待ちます。stop の後に失敗したときは、元のバイナリを起動し直します。そのとき状態のディレクトリに行を残し (`deploy-failed`)、ブリッジは起動するときにそれを読んで、動いている最初の Desk のやることリストに載せてもらいます。

デタッチしたデーモンのログは `<state dir>/bridge.log` に出力されます
(`~/.local/state/herdr/plugins/y011d4.yoicks`、プラグインコマンド内では `$HERDR_PLUGIN_STATE_DIR`)。

## Claude Code の確認 {#checking-claude-code}


Desk は、Claude Code の `claude -p` のストリームのうち、ドキュメントにない部分に頼っています。
init のキー、中断、権限のツール、transcript、使用量のイベントです。
ライブテストは、本物の `claude` を相手にこれらを確かめます。
haiku、使い捨てのディレクトリ、既定のアカウント (`CLAUDE_CONFIG_DIR` なし)、偽の herdr を使い、セッション 1 つと再開 1 回で、短いターンを 6 回ほど行います。
項目ごとに `PASS`/`FAIL` の行を表示し、終わると自分の `~/.claude/projects/` のエントリを消します。
このテストがバイナリに入ることはありません (`claudelive` タグ)。CI では vet だけを行います。

```bash
go test -tags claudelive -count=1 -run TestClaudeLive -v ./internal/app
```

`scripts/claude-canary.sh` は、link したチェックアウトからこのテストを定期的に実行し、結果を `<state dir>/canary.json` に書きます。
ブリッジは、このファイルを毎分読みます。
結果は state の `claudeCheck` に入ります (Settings の Connection にも出ます)。
確認が失敗すると、Desk それぞれに警告が出ます。
版の警告 ([後述](#supported-versions)) は、最後の確認の結果も伝えます。
失敗した確認は、それぞれ一度だけ通知されます (ntfy、PC、アプリ)。
スクリプトがテストを実行するのは、Claude Code の版が最後の確認のときと違うときか、その確認から 24 時間たったときだけです (`--force` を付けるとすぐに実行します)。
1 時間ごとの systemd のユーザータイマーがスクリプトを実行します:

```bash
sh scripts/claude-canary.sh install   # writes ~/.config/systemd/user/yoicks-claude-canary.{service,timer}
systemctl --user daemon-reload && systemctl --user enable --now yoicks-claude-canary.timer
```

スクリプトがタイマーを自分で有効にすることはありません。
確認 1 回には haiku の短いセッション 1 つを使います (数万トークンで、ほとんどはキャッシュ)。
1 日に 1 回ほどと、Claude Code の更新ごとに 1 回です。
少ない量ですが、週ごとの利用枠の一部を使います。
利用枠が残り少ないときは、`config.json` の `"canary": false` か `systemctl --user disable --now yoicks-claude-canary.timer` で止めてください。

- **組み込み:** 実際の Claude Code での確認と [`scripts/claude-canary.sh`](./reference/files#checkout)。ブリッジは最後の結果を表示し (Settings の Connection)、失敗している間は警告し、失敗した確認ごとに 1 回知らせます。
- **Yoicks の外:** 実行するのは、`claude-canary.sh install` が書き、あなたが有効にする 1 時間ごとの [systemd のユーザータイマー](./reference/files#systemd)です (スクリプト自体は、Claude Code の版が変わったときか 24 時間たったときだけ確かめます。`go` とチェックアウトが要ります)。
- **止めるには:** `config.json` に `"canary": false` (読むのはスクリプトで、ブリッジではありません)、またはタイマーを無効にします。

同じテストは、アカウントなしで、どの版の Claude Code でも実行できます。
`CLAUDE_LIVE_API=fake` を付けると、ループバックの偽の Anthropic API (`tools/fakeapi`) がモデルの代わりに答えます。
ログインは、一時的な `HOME` に置いた架空の `claude.ai` の認証ファイルです。
あなたの `~/.claude` は読まれず、サブスクリプションの確認も Desk と同じく、手を加えずに行われます。
確かめるのは Yoicks と Claude Code のつながりで、モデルのふるまいではありません。利用枠も使いません。
メッセージの取り消し (対応を告げる版が、まだ答えのないものだけを取り除くこと) は、ここでだけ確かめます。
もう一つのテスト `TestClaudeTUI` (`internal/question`) は、同じやり方でワーカーを確かめます。
Claude Code の TUI を専用の tmux で動かし、偽のモデルが質問をして、Yoicks がスマートフォンから答えるときと同じくキーで答えます。
`scripts/claude-matrix.sh` は、版のバイナリを npm から取ってきて (約 150 MB。レジストリの sha512 で確かめ、`~/.cache/yoicks/claude/<version>/` に置きます)、それで両方のテストを実行します。
ユーザー名前空間が使えるときは、ネットワークを切って (`unshare -rn`) 実行します:

```bash
sh scripts/claude-matrix.sh 2.1.341   # about 5 s once downloaded; needs go, curl, jq, openssl and tmux
```

`PASS`/`FAIL` の行と `{version, ok, failed}` (`headless:<item>`、`tui:<item>`) を表示します。
出力ディレクトリには、偽の API が受けたリクエストを含む全出力が残ります。版が新しいエンドポイントを呼ぶと、そこに 404 として出ます。
CI は、公開された最新の 10 版と、一覧 (後述) にある版で、これを 1 版 1 ジョブで実行します (`.github/workflows/claude-matrix.yml`)。
実行するのは毎晩、手動 (版を指定することもできます)、一覧か偽の API かこれらのテストを変える PR のときです。
実行のサマリーには、版ごとに一覧にあるかどうか、Desk とワーカーの結果、失敗した項目の表が出ます。
最新の 10 版での実行では、その下に、一覧を変えるべきかどうかと、一覧に入るべき版が出ます。

### 対応する版 {#supported-versions}

[`internal/app/claude-versions.txt`](https://github.com/y011d4/herdr-yoicks/blob/main/internal/app/claude-versions.txt) は、
Yoicks が対応する Claude Code の版を 1 行に 1 つずつ並べた一覧です。
公開された最新の 10 版のうち、Desk とワーカーの両方の確認を通ったものが入ります。一覧は両方で 1 つです。
最新の 10 版から外れた版は外します。
ブリッジはこの一覧を埋め込み、マトリクスはこれと結果を照らし合わせ、`claude-canary.sh` は確かめた版が一覧にあるかを伝えます。

一覧を変えるのは PR だけで、その PR はワークフローが作ります (`scripts/claude-versions.sh`)。main での毎晩の実行
(または main での最新の 10 版の手動の実行) で一覧を変えるべきとわかると、`bot/claude-versions` のブランチから PR を 1 つ開くか、
開いているものを更新します。中身は main の最新のコミットに、あるべき一覧と、その最新の版にした fakeclaude の既定の版
(`tools/fakeclaude/main.go`) を載せたものです。PR の本文には、何が変わるか、実行の表 (各版はそのジョブへのリンク付き)、実行へのリンクがあり、
タイトルが変更の中身 (`add`、`drop`) です。ブランチを force-push するのは提案する一覧が変わったときだけです (そのとき、手で足したコミットは消えます)。
main がその一覧になったとわかった次の実行が、PR を閉じてブランチを消します。PR は [GitHub App](#claude-versions-app) のトークンで作るので、
その CI が動きます (ワークフロー自身のトークンで作った PR では何も動きません)。

失敗した版は外さずに印を付けます。一覧にある版は、Yoicks が壊れたのか確認そのものが失敗したのかを誰かが見分けるまで、提案する一覧に残ります
(最新の 10 版がすべて同じ項目で失敗したときは、確認のほうが疑わしいと書きます)。PR があれば PR がそう書きます。
一覧を変える必要はないのに失敗した版があるときは、代わりに `claude-versions` のラベルの GitHub issue を 1 つ開くか、開いているものを更新します。
タイトルは失敗した版です。PR を作れなかったとき (App がない、`pr` ジョブが失敗した、main ではない実行) も、変更の中身を issue に書き、
どの理由かを添えます。もう伝えることがないとわかった次の実行が、issue を閉じます。

### PR を作る GitHub App {#claude-versions-app}

ワークフローの `pr` ジョブは、あなたが持つ GitHub App として PR を開きます。App はこのリポジトリにだけインストールし、
ジョブは実行ごとにトークンを発行します (`actions/create-github-app-token`、コミットで固定)。そのトークンでできるのは、リポジトリの内容と
PR を書くことだけで、ジョブの終わりに取り消されます。App の 2 つのシークレットは、リポジトリではなく `claude-versions` という環境
(environment) に置きます。GitHub はリポジトリのシークレットを実行がキューに入った時点で実行全体のために読み込みますが、
環境のシークレットは、その環境を名指ししたジョブが始まったときにだけ読み込むからです。名指しするのは `pr` ジョブだけです。
このジョブは main でだけ、マトリクスの後に動き、チェックアウトとトークンのアクションとスクリプト以外は何も動かしません。
npm から Claude Code を取ってきて動かすジョブが、シークレットに触れることはありません。シークレットがないと PR は作らず、
issue に App が設定されていないと書きます。

設定の手順です (一度だけ、リポジトリの持ち主が行います)。

1. **App を作る**: GitHub の自分の **Settings** → **Developer settings** → **GitHub Apps** → **New GitHub App**。
   - **GitHub App name**: 空いている名前なら何でも (例: `<you>-claude-versions`)。**Homepage URL**: リポジトリの URL。
   - **Webhook**: **Active** のチェックを外します (Webhook の URL もシークレットもイベントもなし)。
   - **Repository permissions**: **Contents: Read and write** と **Pull requests: Read and write**。**Metadata: Read-only** は
     GitHub が自動で付けます。ほかのリポジトリ、組織、アカウントの権限は付けません。
   - **Where can this GitHub App be installed?**: **Only on this account**。最後に **Create GitHub App**。
2. **ID と鍵**: App のページで **App ID** を控えます (**Client ID** でもかまいません)。**Private keys** の
   **Generate a private key** を押すと、ブラウザが `.pem` ファイルをダウンロードします。
3. **インストールする**: App のページ → **Install App** → 自分のアカウント → **Only select repositories** → このリポジトリ
   → **Install**。
4. **環境とシークレット**: リポジトリの **Settings** → **Environments** → **New environment** で、`claude-versions` という名前で作ります。
   **Deployment branches and tags** で **Selected branches and tags** → **Add deployment branch or tag rule** → `main`。
   **Environment secrets** に `CLAUDE_VERSIONS_APP_ID` (App ID) と `CLAUDE_VERSIONS_APP_PRIVATE_KEY` (`.pem` ファイルの全体。
   `-----BEGIN`/`-----END` の行も含めます) を足します。終わったら `.pem` ファイルをディスクから消します。

次の毎晩の実行 (または main で **Actions** → **Claude Code matrix** → **Run workflow**) から使われます。`pr` ジョブのログにトークンの発行が出て、
PR の作成者は App (`<App の名前>[bot]`) になります。

- **鍵を替える**: App のページでもう一度 **Generate a private key** を押し、新しい `.pem` ファイルを `CLAUDE_VERSIONS_APP_PRIVATE_KEY` に入れてから、
  **Private keys** で古い鍵を消します (App は鍵を同時にいくつも持てるので、その間も止まりません)。GitHub の鍵に期限はないので、
  自分で決めた間隔で替えてください。漏れたかもしれないときはすぐに替えます。
- **取り消す**: **Private keys** で鍵を消せば、新しいトークンはもう発行できません (発行済みのトークンは長くても 1 時間で切れ、
  ジョブは終わりに自分のトークンを取り消します)。すべて止めるなら、App を **Suspend** するか **Uninstall** します
  (自分の **Settings** → **Applications** → **Installed GitHub Apps** → **Configure**)。App を消してもかまいません。
  シークレットがなければ、ワークフローは issue に戻ります。

一覧にない版でも、何も拒みません。Desk に警告が出ます:

- **Desk 自身の `claude`** (`version`。起動のたびに): その版が対応する版より新しい (まだ一覧にない。確かめていないか、確認に通らなかった) のか、
  それより古い (更新してください) のか、その間なのかを、最後の確認の結果と一緒に伝えます。
  Desk のほかの警告と同じく、セッションごとに 1 回通知します。
- **ワーカー** (`worker_version`): Desk の Claude アカウントのエージェントのうち、transcript の最新の返答を一覧にない版が書いたものを、
  名前と版で挙げます。新しい版と古い版は同じように言い分けます。ブリッジはおよそ 1 分ごとに確かめます。
  そのワーカーが動いている間ずっと続くものなので、表示だけで、通知はしません。

## Yoicks の開発 {#developing}

Yoicks 自身のリポジトリで作業するときだけのものです。インストールしたプラグインには関係しません。

| ふるまい | 決めるもの | 場所 |
|---|---|---|
| CI | リポジトリ | `.github/workflows/ci.yml` |
| Claude Code の版のマトリクス | リポジトリ | `.github/workflows/claude-matrix.yml`。最新の 10 版の Claude Code を偽の API で毎晩確かめます。[対応する版の一覧](#supported-versions)を変えるべきときは、設定した [GitHub App](#claude-versions-app) が PR を開きます |
| e2e のチェック | リポジトリ | `tools/e2e/`。CI は Tier 1 を PR ごとと main への push ごとに実行します |
| PR のスクリーンショット | リポジトリ | `screenshots.yml` が main と PR の画面を撮り、`screenshots-publish.yml` が比べて `screenshots` のステータスを付けます |
| 変わったスクリーンショットの承認 | メンテナー | PR のボットのコメントのチェックボックスに印を付けること。承認するのは変わったコンポーネントのショットで、数枚の全画面ショットは表示されるだけで承認の対象ではありません。ほかに承認する方法はありません |
| main へのマージに必要なチェック | Yoicks の外 | GitHub のブランチ保護 (リポジトリの設定。ここでは `web`、`bridge`、`e2e`、`screenshots`) |
| 動いているブリッジへのデプロイ | リポジトリ | `sh scripts/redeploy.sh main`。そのコミットの CI の実行が通るまで (`gh` で) 待ちます |
| Claude Code で確認なしにそのデプロイを実行できること | Claude Code の設定 | [チェックアウトの `.claude/settings.json`](./reference/files#checkout) がそのコマンドだけを許可しています。ロールバックは確認します |
| orchestrator がマージのあとにデプロイすること | あなた | スケジュールの指示か、その `local.md` ([やることリストの見張り](./guide/desk#todo-watch)) |
| git のフック | Yoicks の外 | [クローンの `.git/hooks`](./reference/files#checkout) にあるものはあなた自身のものです。リポジトリには含まれません |
| リリース | リポジトリ | `scripts/release.sh` ([リリース](#releasing)) |

## リリース {#releasing}

メンテナー向け。リリースするコミットの、変更のないチェックアウトで:

```bash
scripts/release.sh 0.2.0    # 一時的な worktree で、固定した Go のツールチェーンで dist/release/* を作り、
                            # release/checksums.txt とマニフェストの版を書く
git add herdr-plugin.toml release/checksums.txt && git commit -m "release v0.2.0" && git tag v0.2.0
git push origin main v0.2.0
gh release create v0.2.0 dist/release/* --title v0.2.0 --notes "…"
```

バイナリは作ったまま、圧縮せずに上げます。そのチェックサムはタグと一緒にコミットしたもので、
`scripts/plugin-build.sh` がインストールのときに照らし合わせます。リリースノートには、確認した herdr の版と、
対応する Claude Code の版 ([一覧](#supported-versions)) を書いてください。
