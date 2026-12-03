# 設定 (config)

## どこで何が決まるか {#where}

Yoicks のふるまいは、それぞれ [5 つの出どころ](#sources)のどこかで決まります。
思っていなかったことが起きたとき、このページを見れば、それがどこで決まっていて、どこを変えればよいか (あるいは変えられないこと) がわかります。

### 5 つの出どころ {#sources}

| 出どころ | 中身 | 誰が編集するか |
|---|---|---|
| **組み込み** | [`yoicks` のバイナリ](./files#herdr-dir)と、それに同梱の orchestrator の規則 ([`orchestrator/rules.md`](https://github.com/y011d4/herdr-yoicks/blob/main/orchestrator/rules.md)) | 誰も編集しません。Yoicks の更新で変わります |
| **`config.json`** | プラグインの設定 ([場所](./files#herdr-dir)) | あなた |
| **Desk のファイル** | [その Desk のディレクトリ](./files#desk-dirs) `desks/<名前>/` の `desk.json` (表示名、スケジュール、リポジトリ) と `env.json` ([環境変数](#env-json)) | あなた、またはアプリ |
| **orchestrator のファイル** | [そのディレクトリ](./files#desk-dirs) | `CLAUDE.md`、`rules.md`、`.claude/settings.json` は Yoicks が書き直します。`local.md` と `.claude/settings.local.json` はあなたのものです |
| **Claude Code の設定** | [アカウントのもの](./files#claude-accounts)、[リポジトリのもの](./files#repositories)、orchestrator のもの | Yoicks が書くのは orchestrator の `.claude/settings.json` だけです |
| **Yoicks の外** | herdr、git、direnv、`gh`、systemd、GitHub、ネットワークの経路 | あなたが、それぞれの道具で |

### Desk と orchestrator {#where-desks}

| ふるまい | 決めるもの | 場所 |
|---|---|---|
| どの Desk があるか、その名前、表示名、並び順 | それぞれのディレクトリ | `desks/` の下の、`desk.json` があるディレクトリ 1 つが Desk 1 つです。名前はディレクトリの名前、表示名は `desk.json` の `label` です (無ければ `default` が 1 つ)。並び順は `config.json` の `desk_order` です。手で、またはアプリで (Settings (⚙) → **Desks** で、その Desk。追加は **+** か **Add a Desk**) |
| それぞれが動く Claude アカウント | その `env.json` | `CLAUDE_CONFIG_DIR` ([`env.json`](#env-json))。無ければ既定のアカウント (そのディレクトリの上に direnv の `.envrc` があっても変わりません) |
| orchestrator が動かすプログラム | 組み込み | `launch_profiles` に関係なく、いつもブリッジ自身の子プロセスとしての `claude -p` ([Desk](../guide/desk)) |
| 仕事の渡し方、ワーカーの追い方、報告、片付け | 組み込み | その [`rules.md`](./files#desk-dirs) |
| どのリポジトリを受け持つか、答える言語、いつデプロイしてよいか… | あなた | その [`local.md`](./files#desk-dirs)。エディターで、またはアプリから (Settings → **Desks** → **Rules**) |
| orchestrator が実行できるもの | 組み込み | ブリッジが渡すコマンドライン。AskUserQuestion と Yoicks のツールだけで、シェルはありません。ディレクトリの設定で足すことはできません |
| 自分のアカウントのエージェントだけを見て動かすこと | 組み込み | 無効にはできません ([何に触れられるか](../guide/orchestrators#what-it-can-reach)) |

### ワーカー {#where-workers}

| ふるまい | 決めるもの | 場所 |
|---|---|---|
| orchestrator がワーカーを動かすツール | 組み込み | [`yoicks` のコマンド](./cli)と同じものがツールになり、`todo` が加わります |
| ワーカーを起動できるプログラム | `config.json` | `launch_profiles`。組み込みの `claude`、`codex`、`opencode` に重ねます。ファイルかアプリの Settings → **Launch profiles** で変えます。Yoicks は許可するプログラムの一覧を持ちません (herdr は自分の対応するエージェントの種類を起動します) |
| いつどのプロファイルを使うか (調べもの用の安いもの、など) | あなた | `local.md` |
| 新しい worktree の置き場所 | 組み込み | [リポジトリの隣](./files#repositories) |
| ワーカーの Claude アカウント | 組み込み | orchestrator と同じ。そのディレクトリの direnv が別のアカウントになる場所では断ります (`CLAUDE_CONFIG_DIR` の無いディレクトリは既定のアカウント)。新しい worktree では、direnv で確かめられない場所も断ります |
| 新しい worktree のアカウント | Yoicks の外 | リポジトリの上にある [`.envrc`](./files#repositories) |
| Codex のワーカーのログイン | `env.json`、または Yoicks の外 | そのアカウントの [Codex ホーム](./files#codex-homes)。`env.json` の `CODEX_HOME`、無ければディレクトリに効く [`.envrc`](./files#repositories) の `CODEX_HOME` です (新しい worktree では `.envrc` に必要です)。どちらも無ければ、Desk が既定の Claude アカウントでないかぎり断ります ([Codex のワーカー](../guide/orchestrators#codex)) |
| ワーカーの Claude Code の次の入力の候補 | 組み込み | Yoicks が開くタブでは止めます (`CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false`)。新しい worktree のエージェントだけは最初の Clear まで出ます (herdr は worktree に環境変数を渡せません)。どちらでも、orchestrator が画面を読むときは除きます ([次の入力の候補](../guide/orchestrators#prompt-suggestions)) |
| ワーカー自身の権限と確認 | Claude Code の設定 | ふつうの Claude Code と同じく、[そのアカウント](./files#claude-accounts)と[リポジトリ](./files#repositories)の設定です。Yoicks は何も書きません。確認にはそのペインであなたが答えます |
| ワーカーの名前の下の目的の行 | orchestrator | `agent_start` の `purpose`。同梱の規則が付けるよう求めています |

### Desk の動き方 {#where-headless}

| ふるまい | 決めるもの | 場所 |
|---|---|---|
| 起動すること | あなた (Desk で) | **Start**。セッションを再開します。ブリッジの再起動では、動いていたものを再開します |
| サブスクリプションだけで動くこと (API キーの課金を断る)、落ちたあとの再起動、ブリッジと一緒に止まること | 組み込み | [Desk](../guide/desk) |
| モデル | あなた (Desk で) | 選んだものは[その Desk のディレクトリ](./files#desk-dirs)に残り、起動のたびに渡します |
| Compact、Clear、Stop | あなた (Desk で) | その **⋮** |
| 動いている間に変わった `local.md` を読ませる | あなた (Desk で) | その **⋮** → **Reload rules**、または Settings → **Desks** → **Rules** → **Reload now** (同じセッション)。押さなければ次の起動で |
| 質問を後回しにすること、あとで答えること、取り下げること | あなた (Desk で)。知らせが来たとき、質問が出てから 1 分以上たっていれば、ブリッジも後回しにします | [質問](../guide/desk#questions)。後回しになった質問を orchestrator がどう扱うかは、同梱の規則にあります |
| 使用量の行 (`5h · 7d · ctx`) と、コンテキストが 70% を超えたときのオレンジの印 | 組み込み | Claude Code 自身のストリームと `get_usage` (モデルごとの上限) から。設定するものはありません |

### ブリッジへの到達 {#where-network}

| ふるまい | 決めるもの | 場所 |
|---|---|---|
| バインドアドレスとポート | `config.json` | `host`、`port` (`HERDR_YOICKS_HOST` と `HERDR_YOICKS_PORT` が優先) |
| 接続用 QR の URL | `config.json` | `public_url`。ファイルで、またはアプリの Settings で変えます。未設定なら Tailscale を検出します |
| 経路 (`tailscale serve`、リバースプロキシ、トンネル) | Yoicks の外 | [スマホへの公開](../guide/phone) |
| bearer トークン、既定でループバックだけ、頼まれない限り外へのリクエストはしないこと | 組み込み | [セキュリティモデル](./security) |

## config.json {#keys}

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
  "desk_order": [],
  "launch_profiles": {
    "claude": { "argv": ["claude"] },
    "codex": { "argv": ["codex"] },
    "opencode": { "argv": ["opencode"] }
  }
}
```

| キー | 既定 | 反映 | アプリでは |
| --- | --- | --- | --- |
| [`host`](#host) | `127.0.0.1` | ブリッジの再起動で | 表示のみ (Settings → **General**) |
| [`port`](#port) | `8390` | ブリッジの再起動で | 表示のみ (Settings → **General**) |
| [`public_url`](#public-url) | なし | 接続ペインが次にリンクを作るとき | Settings → **General** |
| [`notify_url`](#notify-url) | なし | ブリッジの再起動で | 表示しない |
| [`desk_order`](#desk-order) | 名前順 | ブリッジの再起動で | Settings → **Desks** (**Move earlier**、**Move later**) |
| [`launch_profiles`](#launch-profiles) | `claude`、`codex`、`opencode` | ブリッジの再起動で | Settings → **General** |
| [`canary`](#canary) | 有効 | 確認の次の実行で | Settings → **General** |
| [`autostart`](#autostart) | 有効 | herdr のサーバーの次の起動で | 表示しない |
| [`pr_watch`](#pr-watch) | もう読まれません | | |

### `host` {#host}

バインドアドレス。`127.0.0.1` のままにして前段に経路を置くのが推奨です
([スマホへの公開](../guide/phone) を参照)。LAN / VPN の IP にバインドすると直接プレーンな HTTP を
配信します (動作はしますが、PWA はセキュアコンテキスト外で動くため Service Worker も
システム通知も使えません)。

### `port` {#port}

ブリッジのポート (デフォルト 8390)。

### `public_url` {#public-url}

**リモートアクセスの中心スイッチ**。スマホがブリッジに到達するためのベース
URL です。例: `"https://herdr.example.com"` (リバースプロキシや Cloudflare Tunnel)、ngrok の
URL、`"https://gram.your-tailnet.ts.net"` (Tailscale) など。接続用の QR ペインはこの値から
リンクを組み立てます。未設定の場合、ペインは Tailscale の自動検出 (serve の HTTPS アドレス、
無ければ tailnet IP)、次いで `http://127.0.0.1:<port>` にフォールバックします — Tailscale
以外の経路では必ず設定してください。[スマホへの公開](../guide/phone) も参照してください。

### `launch_profiles` {#launch-profiles}

名前を付けたエージェントの起動プロファイルです。orchestrator の `agent_start` (その `profile`)、
`yoicks agent start --profile`、Clear、`POST /api/agents` が使います。各エントリは `{ "argv": [...] }` で、`argv[0]` は herdr が知っている
エージェントの種類 (`claude`、`codex`、`opencode`、…。実行ファイルは herdr が選びます)、残りは固定の
フラグです (呼び出し側は、API の `POST /api/agents` も含めて*プロファイル名*を選ぶだけで、生のコマンドは
渡しません)。自分のエントリは上の組み込みのデフォルトに重ねられます (同じ名前ならその `argv` を
上書きし、新しい名前は追加し、形の崩れたエントリは無視します)。たとえば
`"claude-yolo": { "argv": ["claude", "--dangerously-skip-permissions"] }` のように別の起動方法を足せます。
アプリでも変えられます (Settings → **Launch profiles**)。
`codex` のプロファイルのワーカーは、Desk の Codex ホーム (その `env` の `CODEX_HOME`) で動きます。
[Codex のワーカー](../guide/orchestrators#codex) を参照してください。

### `desk_order` {#desk-order}

Desk の並び順 (名前の並び) です。ここに無い Desk は、その後ろに名前順で並びます。Desk そのものはこのファイルのキーではありません。次の節を見てください。

### Desk: それぞれのディレクトリ {#orchestrators}

あなたの **orchestrator** です。話しかける相手の Claude Code エージェントで、仕事をほかのエージェントに渡し、結果を伝えます。
それぞれが、データのディレクトリの `desks/<名前>/` という自分のディレクトリを持つ Desk です ([ファイルとディレクトリ](./files#desk-dirs))。
そこにある、`desk.json` があるディレクトリ 1 つが Desk 1 つで、名前はディレクトリの名前です (無ければ `default` が 1 つ)。
`desk.json` は `{ "label", "repos", "schedules" }` で、`label` はスマホでの
表示名です。起動するときの環境変数は、その隣の [`env.json`](#env-json) にあります。ふつうは `CLAUDE_CONFIG_DIR` で Claude アカウントを選びます
(`"~/.config/claude/work"`。先頭の `~` は展開します)。これで、たとえば仕事用と個人用の orchestrator を
分けておけます。どれもブリッジ自身の `claude -p` として動きます ([Desk](../guide/desk))。
`schedules` は、決めた時刻に、あるいはコマンドが新しいものを見つけたときに、その Desk を起こします ([スケジュール](../guide/schedules))。
毎分読み直すので、再起動は要りません。
`repos` は、ふだん作業するリポジトリ (ディレクトリ。`~` は展開します) です。Desk の入力欄が、メッセージがどのリポジトリの話かを
選べるように並べます ([Desk](../guide/desk))。アプリがそのまま読むので、これも再起動は要りません。
それぞれのディレクトリはプラグインが自分で用意し ([orchestrator](../guide/orchestrators) を参照)、起動は
その Desk の **Start** で行います (止まっている間も Desk は開けます)。`"mode"` のキーはもう読みません。
`"headless"` なら何も変わらず、ほかの値 (`"tui"` など) ならブリッジの起動時に `bridge.log` に一度だけ書き、
その Desk もほかと同じように動かします。

`config.json` に `orchestrators` のキーがあれば (古い Yoicks のものか、手で書いたもの)、次のブリッジの起動でそれぞれのディレクトリに移します。
各項目のキーは `desk.json` に、`env` は `env.json` に (`config.json` の隣の `env.json` の値が優先です)、並び順は `desk_order` に入ります。それまでアプリからは保存しません。
シンボリックリンクの `config.json` は置き換えないので、`orchestrators` があるとブリッジは起動しません。その起動のあいだだけ普通のファイルにして、起動のあとに残った内容をリンク先のファイルに写してください。

### `notify_url` {#notify-url}

バックグラウンドプッシュ通知用の任意の [ntfy](https://ntfy.sh) トピック URL。
例: **自己ホスト**した ntfy インスタンスに対する `https://ntfy.example.internal/herdr`。未設定
(デフォルト) の場合、ブリッジは通知を外へ送りません (ほかに外と通信するもの: [セキュリティ](./security#network))。アプリを閉じている間も
プッシュを受け取りたい場合は、ntfy を自己ホストして tailnet にバインドし、ntfy の Android
アプリを同じトピックに向けてください。

### `canary` {#canary}

`false` にすると、Desk のために Claude Code を定期的に確かめる
`scripts/claude-canary.sh` を止めます ([Claude Code の確認](../development#checking-claude-code) を参照)。

### `autostart` {#autostart}

`false` にすると、ブリッジは herdr と一緒には起動しなくなります。herdr のサーバーが起動するたび (再起動のあとなど)
にプラグインの起動フックが `start` を実行し、ブリッジが動いていれば何もしません。`false` のときは何もせず、
ブリッジは start アクションか `server` ペインからだけ起動します。その出力は
`herdr plugin log list --plugin y011d4.yoicks` に載ります (`"event": "startup"`)。

### `pr_watch` {#pr-watch}

もう読まれません。やることリストの PR を GitHub に問い合わせていたブリッジの機能は無くなりました
(このキーが残っているファイルでは、ブリッジのログに 1 回そう出ます)。いまは Desk のスケジュールで同じことができます
([To-do watch](../guide/schedules#todo-watch) のテンプレートから)。

## Desk の環境変数: その `env.json` {#env-json}

Desk ごとの環境変数は、その Desk のディレクトリの `env.json` (`desks/<名前>/env.json`) に入ります。

```json
{ "CLAUDE_CONFIG_DIR": "~/.config/claude/work", "CODEX_HOME": "~/.config/codex/work", "GH_TOKEN": "…" }
```

ここには秘密 (orchestrator の道具が使うトークンなど) が入ることがあるので、`config.json` にも `desk.json` にも入れません。どちらもそのまま人に見せたり共有したりできます。
Desk のディレクトリと、その `desk.json`、`env.json` は持ち主だけが読めるようにします。アプリからの保存は、ファイルもバックアップもモード 0600 (ディレクトリは 0700) で書きます。
ほかのユーザーも読めるもの (手で作ったもの。ふつうの umask では 0644 です) は、ブリッジの起動時と、1 分ごとにファイルを見るときにそうして、`bridge.log` に 1 行残します。
シンボリックリンクとそのリンク先はそのままにします。

Desk の `desk.json` に (手で) 書いた `env` も読みます。同じ変数が両方にあるときは `env.json` の値を使い、アプリから次に Desk を保存したときに `env.json` へ移します。
古い Yoicks の `config.json` の隣の `env.json` は、ブリッジの起動時にそれぞれの Desk のディレクトリへ移してから、脇に置きます。
`env.json` が読めないときや JSON のオブジェクトでないときは、その Desk は起動しません (アカウントなしで動かさないためです)。ほかの Desk は動き、アプリからはその上に保存できません。

**変更の反映:** ブリッジは設定 (と Desk のファイル) を起動時に一度だけ読むので、編集のあとは再起動が要ります
(`public_url`、`canary`、Desk の `schedules` は使うたびに読まれるので、再起動は要りません)。
編集から 1 分以内に、アプリの **Settings** が、まだ反映されていないキーを知らせます。そこの **Restart the bridge…** で再起動できます。
動いている Desk は止まり、同じセッションで再開します (途中のターンは打ち切られ、その Desk に伝えられます)。アプリは数秒でつながり直します。
PC では `herdr plugin action invoke y011d4.yoicks.stop` の後に `…start` です。
アプリからの再起動は、アプリが追えない場合と、ブリッジが戻れない場合には断られます。`config.json` が JSON のオブジェクトでないときと、
`host` か `port` が変わったとき (スマホからの経路は古いほうを通っています) です。これらは PC で再起動してください。

**アプリでの表示:** `config.json` の内容は **Settings** (Desk のレールの下端の **⚙**。PC では左端、スマホでは Desk の四角で開くドロワーの中) に出ます。2 つの部分があります。
**General** には、ブリッジ全体のものがあります。定期の確認、public URL、ブリッジが待ち受けているアドレス、起動プロファイルです。
**Desks** には、Settings を開いたときに画面に出ている Desk の項目が出ます (ほかの Desk は、スマホでは上部のチップで、PC では左の一覧で選びます)。その Desk の **Rules**、**Schedules**、
そして **Label, account and environment** の下にその項目そのものがあります (止まっている Desk にもあります)。
どちらの部分も、`notify_url` (ntfy のトピックのアドレスは秘密なので、行き先のホストだけ) と、`CLAUDE_CONFIG_DIR` と `CODEX_HOME` 以外の `env` の値 (名前だけ) は表示しません。

一部はそこで変えられます。

- **Desk** (Settings → **Desks** で、その Desk の **Label, account and environment** の下): 表示名、Claude アカウントのディレクトリ (`CLAUDE_CONFIG_DIR`)、Codex ホーム (`CODEX_HOME`)、**Repositories** (`repos`。1 行に 1 ディレクトリ)、
  Desk の並びの中での位置 (**Move earlier**、**Move later**)、取り外し
  (**Take out…**。止まっているときだけです。[その Desk のディレクトリ](./files#desk-dirs)が `local.md`、やることリスト、セッション、環境変数ごと `removed/` に移ります。そこで消すか、戻せばまた使えます)。
- **Desk のほかの `env`:** 同じフォームに、名前だけが並びます。**Replace** で新しい値にし、**Take out** で取り除き、**Add a variable** で追加します。
  値は入力している間もパスワードのように伏せられます (横の目のボタンで表示できます)。ブリッジは値を送り返さないので、保存したあとはアプリで表示できず、取り除いたものをアプリから戻すこともできません
  (PC にあるその Desk のディレクトリのバックアップには残っています)。Desk の Start が断る変数 (`ANTHROPIC_*` など、`HOME`) は、ここでも設定できません。
  取り除くことはできます。
- **Desk の追加:** Settings → **Desks** にある、新しい Desk 用の同じフォームです。スマホでは Desk の並びの最後の **+** (画面上部の並びと、Settings のチップの最後。上部の並びは Desk が 1 つだけのときも出ます)、
  PC では Desk の並びの最後の **+** や **Add a Desk** (左のレールと Settings の一覧。Desk が 1 つも無いときの画面にもあります) です。どれも Settings をそのフォームで開きます。
  名前はあとから変えられません。ディレクトリ、やることリスト、セッションが名前で決まるためです。
- **定期の Claude Code の確認** (`canary`): Settings → **General** のスイッチです。変更はその場で保存されます。
- **public URL** (`public_url`): Settings → **General** の行の **Edit** で変えます。**Connect phone** の QR が指す先で、トークンはそこへ送られます。
  http(s) のアドレスだけを受け付け、PC への通知には新しいアドレスが出ます。
- **起動プロファイル** (`launch_profiles`): Settings → **General** で、プロファイルの行の **Edit** からコマンドを変えます。
  引数は 1 行に 1 つで、最初の行がプログラムです (`claude`、`codex`…)。**Add a profile** で追加します (名前は Desk と同じく、あとから変えられません)。
  自分で足したものは取り除けて (**Take out…**)、ファイルで変えた組み込みのものは元に戻せます (**Put back as built in…**)。
  Yoicks はどのプログラムも断りません (アプリに届く人は、もともとペインで何でも実行できます)。herdr は自分の対応するエージェントの種類を起動します
  (`herdr agent start --help`)。ブリッジの再起動で反映されます。
- **Desk のスケジュール** (Settings → **Desks** → **Schedules**。止まっている Desk にもあります): それぞれがいつ動くか、最後に何をしたかと、
  その場でオン・オフを切り替えるスイッチが並び、タップか **+ Add a schedule** で編集画面が開きます。**Run now** と **Delete…** もそこにあります
  ([スケジュール](../guide/schedules))。

Desk と起動プロファイルの変更は、ファイルを編集したときと同じく、ブリッジの再起動で反映されます。Settings がそれを、上部のバナー (どちらの部分の上にも出ます) で知らせ、**Restart the bridge…** があります。
スケジュールは再起動を待たず、1 分以内に反映されます。

それ以外は PC でファイルを編集して変えます。`host` と `port` (スマホから変えると届かなくなることがあります)、`notify_url` です。
アプリからの保存は、これらも、ファイルのほかの内容も、順番ごとそのまま残します (最初の保存で、字下げが 2 文字のスペースにそろいます)。
ファイルを置き換えるのは、アプリが読んだときのままのときだけです。その間に変わっていたら、アプリはファイルを読み直して表示し、変更はやり直しになります。
置き換える前の内容は残り (`config.json` のものは状態のディレクトリの `backups/config.json/` に、Desk のファイルのものはそのディレクトリの `backups/` に、それぞれ新しい 20 個。どれもモード 0600)、変わったキー (`env` の変数と起動プロファイルは名前も) を herdr が PC に通知します。
シンボリックリンクの `config.json` と、JSON のオブジェクトでない `config.json` は、アプリからは変えられません。

Desk の環境変数は `config.json` にも `desk.json` にも書かず、その `env.json` に書きます。ファイルのモードも含めて [Desk の環境変数](#env-json) を見てください。

**環境変数による上書き:** `HERDR_YOICKS_HOST` と `HERDR_YOICKS_PORT` は `host` / `port` に
ついて `config.json` より優先されます (`public_url` と `notify_url` は config ファイルのみ)。
優先順位は 環境変数 → `config.json` → 組み込みデフォルト です。
