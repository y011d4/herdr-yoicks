# 設定 (config)

設定は完全に任意です — ブリッジはそのままでも動くデフォルトを持っています。何かを変更したい
ときは、プラグインの config ディレクトリに `config.json` を作成します。そのディレクトリは
次のコマンドで表示できます:

```bash
herdr plugin config-dir y011d4.yoicks
```

すべてのキーは任意で、上書きしたいものだけを含めれば OK です。デフォルトを含めた全体の形は
次のとおりです:

```json
{
  "host": "127.0.0.1",
  "port": 8390,
  "public_url": null,
  "notify_url": null,
  "pr_watch": false,
  "orchestrators": [
    { "name": "default", "label": "", "schedules": [] }
  ],
  "launch_profiles": {
    "claude": { "argv": ["claude"] },
    "codex": { "argv": ["codex"] },
    "opencode": { "argv": ["opencode"] }
  }
}
```

- `host` — バインドアドレス。`127.0.0.1` のままにして前段に経路を置くのが推奨です
  ([スマホへの公開](../guide/phone) を参照)。LAN / VPN の IP にバインドすると直接プレーンな HTTP を
  配信します (動作はしますが、PWA はセキュアコンテキスト外で動くため Service Worker も
  システム通知も使えません)。
- `port` — ブリッジのポート (デフォルト 8390)。
- `public_url` — **リモートアクセスの中心スイッチ**。スマホがブリッジに到達するためのベース
  URL です。例: `"https://herdr.example.com"` (リバースプロキシや Cloudflare Tunnel)、ngrok の
  URL、`"https://gram.your-tailnet.ts.net"` (Tailscale) など。接続用の QR ペインはこの値から
  リンクを組み立てます。未設定の場合、ペインは Tailscale の自動検出 (serve の HTTPS アドレス、
  無ければ tailnet IP)、次いで `http://127.0.0.1:<port>` にフォールバックします — Tailscale
  以外の経路では必ず設定してください。[スマホへの公開](../guide/phone) も参照してください。
- `launch_profiles` — 名前を付けたエージェントの起動プロファイルです。orchestrator の `agent_start` (その `profile`)、
  `yoicks agent start --profile`、Clear、`POST /api/agents` が使います。各エントリは `{ "argv": [...] }` で、`argv[0]` は herdr が知っている
  エージェントの種類 (`claude`、`codex`、`opencode`、…。実行ファイルは herdr が選びます)、残りは固定の
  フラグです (呼び出し側は、API の `POST /api/agents` も含めて*プロファイル名*を選ぶだけで、生のコマンドは
  渡しません)。自分のエントリは上の組み込みのデフォルトに重ねられます (同じ名前ならその `argv` を
  上書きし、新しい名前は追加し、形の崩れたエントリは無視します)。たとえば
  `"claude-yolo": { "argv": ["claude", "--dangerously-skip-permissions"] }` のように別の起動方法を足せます。
  アプリでも変えられます (Settings → **Launch profiles**)。
  `codex` のプロファイルのワーカーは、Home の Codex ホーム (その `env` の `CODEX_HOME`) で動きます。
  [Codex のワーカー](../guide/orchestrators#codex) を参照してください。
- `orchestrators` — あなたの **orchestrator** です。話しかける相手の Claude Code エージェントで、仕事を
  ほかのエージェントに渡し、結果を伝えます。各エントリは `{ "name", "label" }` で、`label` はスマホでの
  表示名です。起動するときの環境変数は、このファイルの隣の [`env.json`](#env-json) にあります。ふつうは `CLAUDE_CONFIG_DIR` で Claude アカウントを選びます
  (`"~/.config/claude/work"`。先頭の `~` は展開します)。これで、たとえば仕事用と個人用の orchestrator を
  分けておけます。どれもブリッジ自身の `claude -p` として動きます ([Home の動き方](../guide/headless))。
  `schedules` は、決めた時刻に、あるいはコマンドが新しいものを見つけたときに、その Home を起こします ([スケジュール](../guide/schedules))。
  毎分読み直すので、再起動は要りません。
  それぞれのディレクトリはプラグインが自分で用意し ([orchestrator](../guide/orchestrators) を参照)、起動は
  その Home の **Start** で行います (止まっている間も Home は開けます)。`"mode"` のキーはもう読みません。
  `"headless"` なら何も変わらず、ほかの値 (`"tui"` など) ならブリッジの起動時に `bridge.log` に一度だけ書き、
  その項目もほかと同じように動かします。アプリを開くと orchestrator の **Home** が
  出ます。そこには、やりとりだけのチャット (ツールの呼び出しは隠します)、その Claude アカウントの
  エージェントのステータスバー (あなたを待っているものと、ほかの数)、動いている間は「doing now」の行が
  あります。orchestrator 自身はエージェントの一覧に出ません。数をタップすると、それらのエージェントが blocked、
  working、done、idle の順に並びます (タップするとそのエージェントのメニューが開きます)。スマホではいちばん上のバーが Home の切り替えボタン (`label` と
  その状態、そこであなたを待っているものの数、最後に追加用の **+**。入りきらなければ横にスクロールします) になり、その下に
  Home のステータスバーが続きます。1 つも設定していなくても、既定の Claude アカウントで動く `default` という Home が 1 つあります。
  アプリを初めて開くとその Home が止まった状態で出て、Home とは何かの 1 行と **Start** があります。PC では代わりに左のレールに Home が並び、それぞれにそこであなたを待っているものの数と、
  エージェントの数 (working、done、idle。0 も薄く出ます) が出ます。クリックするとその Home が開きます。その下の **Other** には、どの Home のアカウントにも属さないエージェントが blocked を先頭に並びます (クリックするとメニューが開き、先頭が **Open in herdr** です。スマホではその通知から開きます)。
  Home のいちばん上のバーはその Home の見出しです (名前と状態、続いてスマホではステータスバーの右にあるもの。使用量とモデル、動いている間は **⋮**。**Compact…**、**Reload rules**、**Clear (fresh session)…**、**Stop…** があります)。
  幅が 1280px 以上なら Home の右にパネルが出て、そこであなたを待っているもの (質問、待っているエージェント、やることリスト) と
  ほかのエージェントが並びます。それより狭いと、ステータスバーに Needs you と数が残ります。
  アプリは最後に使った Home を開き直します (`#/home/<name>`)。なければ動いている最初の Home、それもなければ設定の最初の Home を開きます。
  アプリを閉じている間に通知から開いたエージェントは、閉じるとその Home に戻ります。
- `notify_url` — バックグラウンドプッシュ通知用の任意の [ntfy](https://ntfy.sh) トピック URL。
  例: **自己ホスト**した ntfy インスタンスに対する `https://ntfy.example.internal/herdr`。未設定
  (デフォルト) の場合、ブリッジは外部へのリクエストを一切行いません。アプリを閉じている間も
  プッシュを受け取りたい場合は、ntfy を自己ホストして tailnet にバインドし、ntfy の Android
  アプリを同じトピックに向けてください。
- `canary` — `false` にすると、Home のために Claude Code を定期的に確かめる
  `scripts/claude-canary.sh` を止めます ([Claude Code の確認](../guide/headless#checking-claude-code) を参照)。
- `pr_watch` — `true` にすると、どの orchestrator もマージされた PR に自分で気づけます。ブリッジは
  1 分ごとに、あなたの `gh` (PC と同じログイン) を使い、やることリストにある github.com の PR リンクの状態を
  1 回の GraphQL 呼び出しでまとめて問い合わせます。マージかクローズされた PR の項目は消え、その
  orchestrator に知らせます (`[yoicks] PR merged: <url>`)。これで orchestrator は先に進めます (ローカルの
  rules が許すデプロイや、ワーカーの片付け)。ブリッジの PATH に `gh` があり、ログインしている
  (`gh auth status`) 必要があります。失敗したときは、リストに PR がある Home ごとに、エラー 1 つにつき
  1 回知らせます。既定では無効で、そのときは GitHub に何も送りません。

どのふるまいが組み込みで、どれがこのファイル、orchestrator のファイル、yoicks の外の道具で決まるかは、
[yoicks が決めること、あなたが決めること](./built-in-vs-configured) にまとめています。

## Home の環境変数: `env.json` {#env-json}

Home ごとの環境変数は、`config.json` の隣の `env.json` に、Home の名前ごとに入ります。

```json
{
  "work": { "CLAUDE_CONFIG_DIR": "~/.config/claude/work", "CODEX_HOME": "~/.config/codex/work", "GH_TOKEN": "…" }
}
```

ここには秘密 (orchestrator の道具が使うトークンなど) が入ることがあるので、`config.json` には入れません。`config.json` はそのまま人に見せたり共有したりできます。
どちらのファイルも持ち主だけが読めるようにします。アプリからの保存は、ファイルもバックアップもモード 0600 で書きます。
ほかのユーザーも読めるファイル (手で作ったもの。ふつうの umask では 0644 です) は、ブリッジの起動時と、1 分ごとにファイルを見るときに 0600 にして、`bridge.log` に 1 行残します。
シンボリックリンクとそのリンク先はそのままにします。

`env.json` ができる前のように `config.json` の Home のエントリに書いた `env` も、そのまま読みます。同じ変数が両方にあるときは `env.json` の値を使います。
アプリから次に Home を保存したとき (Settings → **Homes** の Home の **Save**。何も変えていなくてもかまいません。**Move earlier**/**later**、変数の変更も同じです。スケジュールの保存は含みません) に、すべての Home の `env` を `config.json` から `env.json` へそのまま移し、PC への通知にもそう出ます。
それまでは何も移しません。移しても Home が動かすものは変わりません。アプリから `config.json` を外した Home は、`env.json` からも消えます。
`env.json` が読めないときや JSON のオブジェクトでないときは、ブリッジは起動しません (Home をアカウントなしで動かさないためです)。アプリからはその上に保存できず、再起動もできません。

**Home の環境変数が届く先:** その Home 自身の `claude -p`、その Home のスケジュールの確認コマンド (ブリッジの環境変数に重ねます。[スケジュール](../guide/schedules))、
その Home が `agent_start` で起動するワーカー (新しいタブかワークスペースに渡します。[環境変数とワーカー](../guide/orchestrators#home-env)) です。
どれにも、課金にかかわる変数 (`ANTHROPIC_*`、`CLAUDE_CODE_USE_*`、`AWS_BEARER_TOKEN_BEDROCK`)、`HERDR_*`、`TERM`、`HOME`、`XDG_CONFIG_HOME` は渡しません。
渡すのはブリッジが動かしている時点の値で、ファイルの変更はブリッジの再起動のあとに届きます。
ワーカーはほかと同じエージェントなので、自分の環境変数を読んで表示できます。Home には、そのワーカーに見えてかまわないものだけを入れてください。

**変更の反映:** ブリッジは設定 (と `env.json`) を起動時に一度だけ読むので、編集のあとは再起動が要ります
(`public_url`、`canary`、Home の `schedules` は使うたびに読まれるので、再起動は要りません)。
編集から 1 分以内に、アプリの **Settings** が、まだ反映されていないキーを知らせます。そこの **Restart the bridge…** で再起動できます。
動いている Home は止まり、同じセッションで再開します (途中のターンは打ち切られ、その Home に伝えられます)。アプリは数秒でつながり直します。
PC では `herdr plugin action invoke y011d4.yoicks.stop` の後に `…start` です。
アプリからの再起動は、アプリが追えない場合と、ブリッジが戻れない場合には断られます。`config.json` か `env.json` が JSON のオブジェクトでないときと、
`host` か `port` が変わったとき (スマホからの経路は古いほうを通っています) です。これらは PC で再起動してください。

**アプリでの表示:** `config.json` の内容は **Settings** (⚙) に出ます。2 つの部分があります。
**General** には、ブリッジ全体のものがあります。PR watch、定期の確認、public URL、ブリッジが待ち受けているアドレス、起動プロファイルです。
**Homes** には、Settings を開いたときに画面に出ている Home の項目が出ます (ほかの Home は、スマホでは上部のチップで、PC では左の一覧で選びます)。その Home の **Rules**、**Schedules**、
そして **Label, account and environment** の下にその項目そのものがあります (止まっている Home にもあります)。
どちらの部分も、`notify_url` (ntfy のトピックのアドレスは秘密なので、行き先のホストだけ) と、`CLAUDE_CONFIG_DIR` と `CODEX_HOME` 以外の `env` の値 (名前だけ) は表示しません。

一部はそこで変えられます。

- **Home** (Settings → **Homes** で、その Home の **Label, account and environment** の下): 表示名、Claude アカウントのディレクトリ (`CLAUDE_CONFIG_DIR`)、Codex ホーム (`CODEX_HOME`)、
  Home の並びの中での位置 (**Move earlier**、**Move later**)、取り外し
  (**Take out of config…**。止まっているときだけです。ディレクトリとその `local.md`、やることリスト、セッションはディスクに残り、同じ名前で追加すれば戻ります)。
- **Home のほかの `env`:** 同じフォームに、名前だけが並びます。**Replace** で新しい値にし、**Take out** で取り除き、**Add a variable** で追加します。
  値は入力している間もパスワードのように伏せられます (横の目のボタンで表示できます)。ブリッジは値を送り返さないので、保存したあとはアプリで表示できず、取り除いたものをアプリから戻すこともできません
  (PC にある `env.json` のバックアップには残っています)。Home の Start が断る変数 (`ANTHROPIC_*` など、`HOME`) は、ここでも設定できません。
  取り除くことはできます。
- **Home の追加:** Settings → **Homes** にある、新しい Home 用の同じフォームです。スマホでは Home の並びの最後の **+** (画面上部の並びと、Settings のチップの最後。上部の並びは Home が 1 つだけのときも出ます)、
  PC では Home の並びの最後の **Add a Home** (左のレールと Settings の一覧。Home が 1 つも無いときの画面にもあります) です。どれも Settings をそのフォームで開きます。
  名前はあとから変えられません。ディレクトリ、やることリスト、セッションが名前で決まるためです。
- **PR watch** と**定期の Claude Code の確認** (`pr_watch`、`canary`): Settings → **General** のスイッチです。変更はその場で保存されます。
- **public URL** (`public_url`): Settings → **General** の行の **Edit** で変えます。**Connect phone** の QR が指す先で、トークンはそこへ送られます。
  http(s) のアドレスだけを受け付け、PC への通知には新しいアドレスが出ます。
- **起動プロファイル** (`launch_profiles`): Settings → **General** で、プロファイルの行の **Edit** からコマンドを変えます。
  引数は 1 行に 1 つで、最初の行がプログラムです (`claude`、`codex`…)。**Add a profile** で追加します (名前は Home と同じく、あとから変えられません)。
  自分で足したものは取り除けて (**Take out…**)、ファイルで変えた組み込みのものは元に戻せます (**Put back as built in…**)。
  yoicks はどのプログラムも断りません (アプリに届く人は、もともとペインで何でも実行できます)。herdr は自分の対応するエージェントの種類を起動します
  (`herdr agent start --help`)。ブリッジの再起動で反映されます。
- **Home のスケジュール** (Settings → **Homes** → **Schedules**。止まっている Home にもあります): それぞれがいつ動くか、最後に何をしたかと、
  その場でオン・オフを切り替えるスイッチが並び、タップか **+ Add a schedule** で編集画面が開きます。**Run now** と **Delete…** もそこにあります
  ([スケジュール](../guide/schedules))。

Home と起動プロファイルの変更は、ファイルを編集したときと同じく、ブリッジの再起動で反映されます。Settings がそれを、上部のバナー (どちらの部分の上にも出ます) で知らせ、**Restart the bridge…** があります。
スケジュールは再起動を待たず、1 分以内に反映されます。

それ以外は PC でファイルを編集して変えます。`host` と `port` (スマホから変えると届かなくなることがあります)、`notify_url` です。
アプリからの保存は、これらも、ファイルのほかの内容も、順番ごとそのまま残します (最初の保存で、字下げが 2 文字のスペースにそろいます)。
ファイルを置き換えるのは、アプリが読んだときのままのときだけです。その間に変わっていたら、アプリはファイルを読み直して表示し、変更はやり直しになります。
置き換える前の内容は状態のディレクトリに残り (`backups/config.json/` と `backups/env.json/`、それぞれ新しい 20 個。どれもモード 0600)、変わったキー (`env` の変数と起動プロファイルは名前も) を herdr が PC に通知します。
シンボリックリンクの `config.json` と、JSON のオブジェクトでない `config.json` は、アプリからは変えられません。

Home の環境変数は `config.json` ではなく `env.json` に書きます。ファイルのモードも含めて [Home の環境変数](#env-json) を見てください。

**環境変数による上書き:** `HERDR_YOICKS_HOST` と `HERDR_YOICKS_PORT` は `host` / `port` に
ついて `config.json` より優先されます (`public_url` と `notify_url` は config ファイルのみ)。
優先順位は 環境変数 → `config.json` → 組み込みデフォルト です。

> 開発用に bridge を直接実行する場合 (`./bin/yoicks run`)、`config.json` が読み込まれるのは
> `HERDR_PLUGIN_CONFIG_DIR` が config ディレクトリを指しているときだけです
> (`HERDR_PLUGIN_CONFIG_DIR="$(herdr plugin config-dir y011d4.yoicks)" ./bin/yoicks run`)。herdr はプラグインの
> アクションやペインに対してこれを自動設定するため、herdr 経由で起動する分にはそのまま動作します。
