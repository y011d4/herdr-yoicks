# API (スクリプト用)

以下のどのルートも WebSocket も、ブリッジのトークン (接続 URL に入っているもの。[セキュリティモデル](./security))
が要ります。`Authorization: Bearer <token>` で渡します。ブラウザはこのヘッダーを WebSocket に付けられないため、
WebSocket ではサブプロトコル `yoicks.token.<token>` として、`yoicks` と並べて渡します (ブリッジは `yoicks` で答えます)。
URL の `?token=<token>` は読みません。URL はアクセスログに残るためです。トークンが無いと 401
です。開いているのは `GET /healthz` だけです。Desk がリンクしたページ `GET /page/<id>` (最新の版。ほかの版があれば、末尾にそのリンクを足して返します)、その前の版 `GET /page/<id>/<n>`、スクリプトのあるページのリンクの行き先を見せる `GET /page/open?u=<アドレス>` は、トークンの代わりに `GET /api/state` が渡す Cookie で開きます (無いと 404。[HTML のページ](./security#pages))。本文は JSON です。エラーは HTTP のステータスと
`{"error": {"code", "message"}}` で答え、コード (`conflict`、`invalid_params` など) は各ルートに書いてあります。
JSON の例は、ブリッジのテストがコードから書き出したものが、リポジトリの `testdata/contract/` にあります。

## State {#state}

- `GET /api/state` — 正規化したワークスペース / タブ / ペイン / エージェントのツリーと、`orchestrators`
  (`[{ name, label, color, paneId, agents, headless, todos, schedules, activity, pages }]`、config の順) を返します。`color` はアプリでのその Desk の色で、いまの `desk.json` のものです (毎分と保存のあとに読みます。色なしは `""`)。`paneId` は、その orchestrator の
  ためにブリッジが動かす `claude -p` が動いている間は `"hl:<name>"` で、それ以外は `null` です。`agents` はその orchestrator が
  動く Claude アカウントのエージェントのペインで、`null` にはなりません。`headless` はその状態で、`null` にはなりません (止まっているときも):
  `{ status: stopped|idle|working|blocked|done|error, completionSeq, pending: { id, questions, permission? } | null, deferred: [{ id, questions }],
  usage: { fiveHour, sevenDay: { utilization (0–1), resetsAt (ms) } | null, scoped: [{ name, utilization, resetsAt }] | null, contextPct | null, at } | null,
  warnings: [{ kind, message, since, actions: (interrupt|clear)[] }], model, activeModel, models: [{ value, displayName, description, resolvedModel }],
  compact: { state: running|done|failed, from, to, error } | null, compactions: [{ id, from, to, auto }], rulesStale, queued, outbox: [{ id, text, images, at, state: queued|taken|undelivered }] }` です。
  `status` の `error` は、エラーで動いていない Desk (`paneId` は `null`) か、最後のターンが失敗した Desk です (`paneId` があり、理由は警告 `turn_failed` にあります)。後者は動き続けていて、次のメッセージでいつもどおりターンが始まります。`completionSeq` はうまく終わったターンの数で、失敗したターンと中断したターンは数えません。
  `compact` は最後の compact (Desk からのもの、入力した `/compact`、上限の近くで Claude Code が自分で行うもの) で、
  次のターンが終わるまで残ります。`from` と `to` は前後のコンテキストのウィンドウに対する割合 (%) で、わからない間は `null` です。
  `error` は失敗した理由で、失敗していなければ `""` です。`compactions` は、そのセッションの compact がコンテキストをどう変えたかで、古い順に最新の 20 件です。セッションと一緒に保存され、Clear で空になります。`id` はその compact を示すトランスクリプトの行 (compact boundary) の uuid で、そこに出る `user` の項目 `[yoicks] compacted` が同じ `id` を持ちます。`from` と `to` は `compact` と同じで、Claude Code が残ったコンテキストを報告してから入ります。`auto` は、Desk の `auto_compact` を超えてブリッジが自分で実行したものなら true です ([早めの compact](../guide/desk#auto-compact))。`models` は Claude Code の `/model` の一覧から `default` を除いたものです (`default` のモデルは、ほかのどの項目にも
  無ければ、その id のまま残ります)。このブリッジの子プロセスが返すまでは `[]` です。`model` はここで選んだモデルで、選んでいなければ `""` です。`activeModel` は実際に使われているモデル (Claude Code の id) で、
  わかるまでは `""` です。何も選んでいなければ、再開したセッションは最後に動いたときのモデルのままです。`rulesStale` は、子プロセスが読んだ後に `local.md` が変わっている間 `true` です (`reload` か次の起動まで)。`queued` は、動いている子プロセスにまだ渡していない、Desk を起こす知らせの数です (ワーカーの状態の変化、スケジュール、ユーザーがチェックを付けたやること)。子プロセスが動いていなければ `0` です。知らせは最初のものが来てから 3 秒後にまとめて渡すため、`scripts/redeploy.sh` はこれが 0 の間だけブリッジを止めます。`outbox` は、トランスクリプトにまだ出ていないかもしれないユーザーのメッセージで、送った順に並びます。書き込んだときから、Claude Code が扱い終えて 10 秒後まで載ります (`id` は書き込んだときの uuid、`images` は付いている画像の数、`at` は ms)。`state` は、Claude Code が動いているターンの後ろで待たせている間は `queued`、取り込んだら `taken` (トランスクリプトの `user` の項目がその `id` を持ちます。いくつかが 1 つの項目につながったときは、最後のものの `id` です)、取り込む前に子プロセスが終わったとき、またはターンが始まる前に中断で取り消され、その中断で戻されなかったときは `undelivered` です。`undelivered` は `undelivered` で再送するか消すまで残ります。`todos` はその Desk にあるユーザーの
  やることリストです (`[{ id, text, agent, url, due, createdAt, note, topic, source }]`、古い順、`null` にはなりません。その
  orchestrator が、ユーザーがやることとして書き留めたものです。`agent` はワーカーの herdr での名前、`url` は http(s) のリンク、`due` は ms、`note` は載せた理由 (1、2 行)、`topic` はその項目が属する仕事の話題の slug で、どれも
  指定が無ければ `null` です。`source` はその項目を載せた `todo` 呼び出しの tool_use id で、チャットはこれで元の投稿を見つけます。これを残すようになる前の項目では `null` です)。`schedules` はその Desk の[スケジュール](../guide/schedules)の状態です (`[{ id, enabled, nextAt, last }]`、`config.json` の順、`null` にはなりません。
  `enabled` は `config.json` のもの、`nextAt` は次に動く時刻 (ms) で、時刻が来て待っている間 (Desk が止まっている、1 時間の上限) は過去の時刻、動かないとき (止めてある、問題がある、
  送ったメッセージが届く途中) は `null` です。`last` は最後にしたことで `{ at, ok, text }`、失敗なら `ok` が `false`、まだ一度も見ていなければ `null` です。
  スケジュールそのものの中身は `GET /api/config` にあります)。`activity` はその Desk の[出来事のログ](#desk-lists)の位置です
  (`{ last, seen, seenAt, read }`。`last` はいちばん新しい出来事の id で、まだ無ければ `0`。アプリはこれが変わるとログを読み直します。
  `seen` は利用者が見たいちばん新しいもの (どの端末で見たものでも)、`seenAt` はそのときの時刻 (ms) で、まだ一度も見ていなければ `null` です。
  `read` は利用者がチャットで読んだ最後の投稿 `{ at, n }` (時刻 (ms) と、同じ時刻の投稿の中での 1 からの番号) で、まだなければ入りません)。
  `pages` は、その Desk の HTML のページが作られるか、更新されるか、消されると変わる数です。アプリはこれが変わると[ページの一覧](#desk-lists)を読み直します。
  ほかに `claudeCheck` (最後の Claude Code の確認。
  `{ at (ms), version, ok, failed: [items] }`、一度も実行されていなければ `null`)、`purposes` (`{ <paneId>: <one line> }`、
  `null` にはなりません。各ワーカーの目的で、orchestrator の `agent_start` か `agent_prompt` が渡したものです。
  アプリはエージェントの名前の下に表示し、エージェントがいなくなると消えます)、`models` (`{ <paneId>: <model id> }`、`null` にはなりません。
  各 Claude エージェントのモデルで、Claude Code での id です。transcript の最後の返答から取り、毎分見直すので、`/model` で切り替えると次の返答から反映されます。
  まだ返答の無いエージェントにはありません。Codex エージェントは起動したときのモデルで、`-m`/`--model` があればその値、
  無ければ Codex ホームの `config.toml` の `model` です (herdr は Codex のペインをセッションに結びつけないので、そこで
  `/model` で切り替えても反映されません)。どちらも無いとき、またプロファイル (`-p`、`-c profile=…`、トップレベルの `profile`) や
  `-c model=…` で別のモデルになりうるときはありません。アプリはエージェントの種類の代わりに表示します)、`version` (このブリッジのリリース。ソースからのビルドでは `dev`。
  Settings の App version に出ます)、`configStale` (`config.json` のキーのうち、ファイルの値がブリッジの動いている値と違うもの。
  ブリッジはファイルを起動時に読みます。毎分と、`GET /api/config` のたびに確かめます。無ければ `[]`)、`crit` ([crit](../guide/app#crit) がブリッジの `PATH` にあるか。エージェントと PR の **Review diff**)、`critReviews` (crit のレビュー。動いているもの、続いて受け取れる相手のいなかった終わったもの。`[{ id, paneId, url, desk, undelivered }]`、`null` にはなりません。`paneId` はエージェントの、`url` は PR の、`desk` はその Desk、`undelivered` は受け取られなかったメッセージで、それ以外は `null`) も返します。各エージェントの `completionSeq` は herdr の
  `completion_seq` (その idle/done のステータスがどの完了のものか。取得するまでは `null`)、
  `stateChangeSeq` は herdr の `state_change_seq` (herdr でのステータス変化の順序で、アプリはこの順に並べます。
  取得するまでは `null`)、`herdrName` は herdr でのそのエージェントの名前 (`agent.start` で付けた名前で、
  `yoicks agent` と orchestrator の `[yoicks]` 通知もこの名前で呼びます。取得するまでは `null`) です

## WebSocket {#ws}

- `WS /ws` (サブプロトコル `yoicks`、`yoicks.token.<token>`) — `{"type":"state"}` のスナップショットと `{"type":"agent_status"}`
  の遷移、それに orchestrator の新しい警告を伝える `{"type":"orchestrator_alert","name","kind","message"}` を送ります
  (セッションと種類ごとに 1 回。ただし、`turn_failed` は、そのあとうまく終わったターンがあれば、次の失敗でまた送ります。また、ワーカーが対応する一覧にない版の Claude Code で動いていることを伝える `worker_version` は表示だけで、送りません。`notify_url` があれば ntfy にも送ります。`name` が `""` で
  `kind` が `"canary"` のものは Claude Code の確認の失敗で、1 回だけです。`kind` が `"todo"` のものは期限が来たやることリストの項目で、各項目
  1 回ずつ、orchestrator が確かめたあと (確かめなければおよそ 5 分後、止まっている Desk ではすぐ) に、その本文を `message` に入れ、Desk ごとに 1 つの通知にまとめます。`kind` が `"schedule"` のものはスケジュールの確認の失敗 (失敗ごとに 1 日 1 回) か、
  1 時間に 20 回 Desk を起こしたスケジュールを待たせている知らせ (多くても 1 時間に 1 回) で、`message` にそのスケジュールと理由が入ります)。
  orchestrator の working → done と → blocked は、`paneId: "hl:<name>"`
  と、そのラベルを `workspaceLabel` に入れた `agent_status` として届きます (質問の → blocked は、その質問の入った State のあとに届きます)。`{"type":"watch_transcript","paneId":…}` は transcript の
  ライブの追跡を始め、`{"type":"transcript_items",…}` を送ります (`reset` なら作り直し、そうでなければ追加します)。
  `{"type":"unwatch_transcript"}` で止まります (`watch_pane`/`pane_output` と同じ形です)。

## ペインとエージェント {#panes}

- `GET /api/panes/:paneId/read?source=visible|recent&lines=N&format=text|ansi` — `visible` は
  ペインの現在の画面です。herdr 自身の `visible` はデスクトップの表示に従い、その表示は上にスクロールしていることがあるため、
  ブリッジは一番下の画面を読みます (テキストは herdr の `detection`、ANSI は表示領域 1 つ分の高さの
  `recent`)
- `GET /api/panes/:paneId/transcript` — Claude Code のチャット表示用です。ペインの JSONL の
  セッション transcript を、正規化した `items` (`user`/`assistant`/`thinking`/
  `tool_use`/`tool_result`。画像のある `user` の項目は `images` を data: URL として持ちます。行の uuid がある `user` の項目は、それを `id` として持ちます (orchestrator の `headless.outbox` の項目と同じもの)。モデルのセーフガードが止めた `assistant` の項目には `refused: true` が付き、本文は Claude Code の説明です) と、`sessionId`、バイト単位の `cursor` で返します。
  ペインが claude のセッションでないか、その transcript がこのホストに無ければ
  `{"available": false}` を返します。`?session=<id>&after=<cursor>` を付けると、そのセッションの
  cursor より後の項目だけを取得します (差分のポーリング用)。
- `POST /api/panes/:paneId/input` `{"text": "ls", "enter": true}` または `{"keys": ["ctrl+c"]}`
  — `"clear": true` を加えると、テキストが入る前にペインの入力欄を消します (Ctrl+U を繰り返します)。
  こうすると、ここで書いたメッセージは、ペインに直接打ち込まれていた下書きの後ろにつながらず、
  それだけで送信されます
- `GET /api/panes/:paneId/question` — 止まっている Claude Code のペインが待っている質問を、transcript から
  まるごと返します: `{"id", "questions"}`。`id` は AskUserQuestion の tool_use の id です。各問は `question`、
  `header`、`multiSelect`、`options` (`label`、`description`、あれば `preview`。`preview` はモデルが書いたままの
  文字列なので、文字として表示します) を持ちます。ペインが止まっていないとき、transcript に答えていない
  AskUserQuestion がないとき、transcript がこのホストにないときは `{"id": ""}` です (コマンドの許可や
  Codex のペインでは、画面を読みます)
- `POST /api/panes/:paneId/answer` — ペインのダイアログに、PC で答えるのと同じキーを打って答えます。
  キーは 1 つずつ、そのキーを打つ場面だと画面で確かめてから送り、次のキーは画面が変わってから決めます。
  本体は次のどれかです:
  - `{"id", "answers": [{"pick": ["main"], "text": "…", "notes": "…"}]}` — 問の順に 1 つずつの答えです。
    `pick` は選んだ選択肢のラベル (単一選択の問では 1 つ)、`text` は Type something に入れる文、
    `notes` はプレビュー付きの選択肢に付けるメモです (プレビューのある問だけ)。`text` と `notes` は 1 行にします
  - `{"id", "chat": "…"}` — Chat about this: 問をすべて断り、エージェントのターンが終わってから、
    `chat` をメッセージとして送ります
  - `{"prompt", "press", "text"}` — 画面から読んだ質問 (コマンドの許可) です。画面がまだ `prompt`
    (Web が計算する質問の識別子) を表示しているときだけ、`press` の数字を押します。`text` (省略可) は、
    エージェントのターンが終わってから、メッセージとして送ります (Claude Code の **No** はターンを終わらせます)

  画面が答えの想定と違えば (PC で先に答えた、別の質問が来た、打ったキーが 2 秒以内に画面に出ない)、そこで止めて
  409 `question_changed` を返します。`step` は止まった問の番号です (問の数と同じなら確認の画面)。
  答えをそのペインに打っている間は、ほかの答えも `/input` と `/scroll` も 409 `answer_in_progress` になります。
  メッセージを送る必要があるのにペインの Claude アカウントがわからないときは 409 `account_unknown` です
  (メッセージは、答え始めたときのペインと同じアカウントのエージェントにだけ送ります)。キーは送れたのに
  メッセージがエージェントに届かなかったとき (2 分以内にターンが終わらなかった、またはターンを終える代わりに別の質問をした) は
  502 `not_delivered` です
- `POST /api/agents/:target/send` `{"text": "continue"}` — 入力を受け付けられる状態のエージェントにプロンプトを送ります (herdr の
  `agent.prompt`。`text` は空にできません)
- `POST /api/panes/:paneId/scroll` `{"direction": "up", "steps": 3}` — フルスクリーンアプリ向けの SGR ホイールイベント
- `POST /api/panes/:paneId/focus` — herdr の `pane.focus`: PC の herdr がそのペインのワークスペース、タブ、ペインに
  切り替わります (Web の **Open in herdr**。PC のブラウザでのみペインの ⋮ にあります)
- `POST /api/agents` `{"profile": "claude", "cwd": "/path", "name": "review", "task": "…", "workspace": "w7"}`
  — 名前付きの[起動プロファイル](./config)から新しいエージェントを起動します (呼び出し側はプロファイルの名前を渡すだけで、
  生のコマンドは渡しません。プロファイルは `config.json` のもので、`PATCH /api/config` で変えられます)。必須は `profile` だけで、`{"paneId", "name", "agent"}` を返します
  (`task` を渡したときは `"taskDelivered"` も付きます。このとき応答は、エージェントがタスクを受け取れる状態になるまで最大 30s
  待ち、さらに取りかかるまで最大 8s 待ちます。true になるのは取りかかったときだけです。Enter が届かず取りかからないときは
  最大 20s のあいだ Enter を押し直し、それでも動かなければ false にして入力欄を空にします)。エージェントは `cwd` で新しいタブ (その名前のラベル付き) に開きます。
  `"workspace"` を渡すと、そのタブを指定のワークスペースに置きます (渡さなければアクティブなワークスペース)。`name` は
  herdr のエージェント名の規則に合わせて直します (小文字にし、a-z/0-9/`-`/`_`、最大 32 文字)。`cwd` の代わりに `"worktree": {"repo", "branch", "base"}` オブジェクトを渡すと、
  **worktree を作り、そのルートペインでエージェントを起動するまでをアトミックに行います**。エージェントの起動に失敗すると、
  worktree は元に戻します。新しいペインは少し遅れて `/api/state` に現れます。
  新しい worktree は、herdr の worktree のディレクトリではなく、**リポジトリの隣**に `<repo>-wt-<branch>` として作ります (ブランチが空なら
  `worktree/…` の名前を生成します)。そのため、親ディレクトリからリポジトリに効いているもの (たとえば、org のディレクトリごとに
  Claude アカウントを選ぶ direnv の `.envrc`) が、そのチェックアウトにも効きます。
- `POST /api/agents/:target/clear` — 代わりの新しいエージェントを (同じプロファイル、cwd、Claude アカウント、Codex ホームで) 起動し、
  古いペインを閉じます。ペイン id が変わるので、クライアントは新しいペインを追い直します
- `POST /api/panes/:paneId/rename` `{"name": "worker-2"}` — ペインで動いているエージェントの名前を変えます
- `DELETE /api/panes/:paneId` — ペインを閉じてエージェントを止めます

## crit のレビュー {#crit}

- `POST /api/crit` `{"paneId": "…"}` または `{"desk": "<name>", "url": "https://github.com/<owner>/<repo>/pull/<n>"}` —
  [crit での差分レビュー](../guide/app#crit)。crit がブリッジの `PATH` にあるときだけです (無ければ 404 `crit_missing`)。
  エージェントのチェックアウトでの `crit --no-open`、PR なら herdr で開いているそのブランチのチェックアウト (どれかは gh に
  聞きます) での同じもの、それも無ければ herdr で開いている PR のリポジトリのチェックアウトの隣にブリッジが作る worktree
  (`<repo>-wt-review-<n>`。ブランチの最新のコミットに detached で置き、ラウンドの前ごとと、コメントが変わったときにそこへ動かし直します) での同じもの
  (そのチェックアウトが無ければ 404 `no_checkout`) を起動します。同じものがすでに動いていれば、それを返します。crit が待ち受けを
  始めたら `{"id", "open"}` を返します。`open` はタブで開く `/crit/<id>/?code=<一回限り>` で、そのコードを (1 回だけ、2 分以内に)
  そのパス専用の Cookie と引き換え、`/crit/<id>/` に移ります。同じリンクを、引き換えた Cookie を持つブラウザがもう一度開いたときも、そこに移ります。400 `not_a_repo`、409 `review_open` (そのチェックアウトは別のエージェントか項目のレビュー中)、403 `account_unknown` か
  `account_mismatch` (別の Claude アカウントのディレクトリ)、502 `crit_failed` (crit の最後の行付き)。`/crit/<id>/…` は crit の
  画面とその API へのプロキシで、その Cookie でだけ通ります (ベアラートークンではありません)。Cookie が無いときと、
  レビューが終わった後は 404 です。crit の `/api/share*` と `/api/auth/*` は断ります (403)
- `DELETE /api/crit/<id>` — 動いているレビューを止めます (Stop。終わっていないので何も送りません)。受け取れる相手のいなかった
  終わったレビューなら消します (Dismiss)。どちらでもなければ 404 です。未解決のコメントがある **Finish Review** では、
  ブリッジがそれを (`crit comments --json` で) 読み、ファイル、行、ID、返信と、crit での返事の仕方 (`crit comment --session
  <そのセッション> --reply-to <id>`) を付けて、レビューを始めたエージェントに送ります (PR なら To-do の項目のワーカー、いなければ
  動いている Desk)。GitHub には送りません。crit のデーモンは止めず、そのエージェントのターンが終わると (Desk に送ったときと、
  誰も受け取れなかったときはすぐに)、ブリッジが同じ画面で crit の次のラウンド (`crit --session <そのセッション>`) を始めます。
  **Approve** でレビューは終わります

## Desk {#desks}

- `POST /api/orchestrators/:name/start` — config にある orchestrator をブリッジの子プロセスとして起動し (セッションを再開します)、
  `{"paneId": "hl:<name>", "name"}` を返します (ディレクトリと `env` は config から取ります。リクエストは名前を指定するだけです)。
  その前に Claude のサブスクリプションのままであることを確かめます (そうでなければ 409。[`"billing": "any"`](./config#desk-run) の Desk では確かめません)。
  すでに動いているとき、またはそのディレクトリで herdr のペインのエージェントが動いているときも 409 を返します。
- `POST /api/orchestrators/:name/send` `{"text": "…"}`、`…/interrupt`、`…/clear`、`…/stop` —
  orchestrator 用です。send はメッセージを送り (作業中でも送れます)、interrupt はそのターンを中断します。どちらも、
  動いていなければ 409 を返します。clear は、動いていてもいなくても、新しいセッションで起動します (start と同じく
  `{"paneId", "name"}` を返します)。`{"handover": true}` を付けると、ワーカーと最近の話題を新しいセッションに引き継ぎます ([Clear](../guide/desk#clear))。stop は止めます。すでに止まっていても成功します。質問が
  保留中の間 (まだ保留中になっていない、届く途中の質問でも)、send はその質問を `"question": "<その id>"` で指す必要があります (web UI の Chat about this)。指さない send は書き込まずに断ります (409 `question_pending`。web UI はそのメッセージを下書きとして残します)。質問を指した send は、回答ではなく、その質問についてのメッセージです。メッセージを書き込んだあと、`answer` の `chat` と同じように質問を断ります。send に `"answers"` (パネルでそれまでに選んだもの) があれば、それも添えます。send には
  `"images": [{"mediaType": "image/jpeg", "data": "<base64>"}]` を付けられます (最後までデコードできる JPEG、PNG、GIF で、
  最大 4 枚、1 辺 2000 px まで、合計 1 MiB まで。このとき `text` は空でもかまいません)。画像はテキストの前に画像
  ブロックとして書き込みます。条件に合わなければ 400 を返します。web UI の + と貼り付けは、画像を JPEG に縮小・再圧縮して
  添付します。interrupt は、ユーザーが最後に送ったメッセージが中断したターンに入っていたとき (そのターンを
  始めたメッセージか、ターンの途中に書き込んだメッセージ) と、まだ待っていたとき、`{"ok": true, "restore": {"text", "images"?}}` を返します。`restore` は送ったままの
  メッセージで、返すのは 1 回だけです。web UI はこれを入力欄に戻します。それ以外 (ターンがすでに終わっていたとき、`[yoicks]` の起こしで始まったターンなど、ユーザーのメッセージが入っていないターンのとき) では
  `restore` は付きません。まだ待っているメッセージ (`queued`) を戻したときは、orchestrator には届きません。`{"message": "<outbox の id>"}` を付けると、
  待っているそのメッセージだけを戻し、何も中断しません。`{"unanswered": true}` を付けると、最後のメッセージが待っていればそれだけを戻し、そうでなければ、
  そのターンがまだ何も言わずツールも使っていないときだけ中断します。orchestrator には herdr のペインがありません。`/api/panes/hl:<name>/…` と
  `/api/agents/hl:<name>/…` は、`GET /api/panes/hl:<name>/transcript` を除いて 404 になります。
- `POST /api/orchestrators/:name/answer` `{"id": "…", "answers": {"<question>": "<label>"}}` または
  `{"id": "…", "deny": "<message>"}` または `{"id": "…", "chat": true, "answers"?: {…}}` —
  orchestrator の保留中の質問 (`headless.pending`、その AskUserQuestion) に答えます (または断ります)。multiSelect のラベルは
  `", "` でつなぎます。自由なテキストも使えます (Claude Code の "Type something.")。`chat` は Claude Code の "Chat about
  this" で、Claude Code の文言で質問を断ります。その文言には、質問とそれまでに出した回答が並びます。その id が
  保留中のものでなければ 409 を返します。`permission` が true の質問は、その Desk の[自分のツール](./config#desk-run)の使用を
  許可するかどうかです。`header` がツール、質問の文が渡す内容のすべてです ([書き方](../guide/desk#permissions))。動くのは `Run it` と答えたときだけで、`Don't run it` やほかの
  テキストでは断ります。後回しにはできません (409 `not_deferrable`)。
  `{"id": "…", "defer": true}` は保留中の質問を後回しにします (web UI の Answer later)。その AskUserQuestion を「後回しになった (deferred)」という
  メッセージで断るので、ターンは回答なしで先に進み、質問は `headless.deferred` に移ります (古い順。Stop や再起動をまたいで残り、clear と別の Claude アカウントでの起動で消えます)。
  orchestrator を起こす知らせが、出てから 1 分以上たった質問の後ろで待っているときは、ブリッジが自分で同じことをします。
  `headless.deferred` にある id に `answers` を送ると、回答をユーザーのメッセージとして送ります (質問ごとに `> Question: <question>`、空行、回答。
  send と同じ条件で断ります: 別の質問が開いている間は 409 `question_pending`、止まっていれば `not_running`。そのとき質問は残ります)。
  `{"id": "…", "dismiss": true}` はその質問を取り下げ、`[yoicks] deferred question dismissed by the user, no answer will come: <question>`
  で orchestrator を起こします。
- `POST /api/orchestrators/:name/model` `{"model": "<value>"}` — orchestrator のモデルを
  `headless.models` のどれかに設定します (それ以外は 400)。動いているものはその場で切り替わります (Claude Code の `set_model` で、次の
  ターンから)。ターンの実行中は 409、Claude Code が 10 s 以内に答えなければ 504 を返します (答えた時点で保存されます)。止まっているものは、
  次にそのモデルで起動します。設定は再起動と Clear をまたいで保たれます (起動のたびに `--model` を渡します)。
- `POST /api/orchestrators/:name/compact` `{"focus"?: "<要約に残してほしいこと>"}` — orchestrator の会話を
  その場で compact します (Claude Code の `/compact`。focus は 1 行にまとめ、2000 バイトまで)。セッションは要約から続き、
  `headless.compact` がその経過を示します。ターンの合間だけです。ターンの実行中や質問を待っている間は 409 `busy`、止まっているときは
  409 `not_running` を返します。完了としては数えません。
- `POST /api/orchestrators/:name/reload` — 動いている orchestrator を同じセッションで起動し直し、規則 (`local.md`) を
  今の内容で読ませます。会話と、追っているワーカーはそのまま続きます。ターンの合間だけです。ターンの実行中や質問を待っている間は 409 `busy`
  です。最後の出力から 0.5 秒以内に頼まれたときは、先にその残りを待ちます (ターンの後ろで待っていたメッセージは、そのターンが終わった瞬間に始まるためです)。
  待っている間に出力があったときも 409 `busy` で、少し待ってもう一度頼みます。
  止まっているときは 409 `not_running` を返します。
- `POST /api/orchestrators/:name/undelivered` `{"id": "…", "resend": true}` または `{"id": "…", "dismiss": true}` —
  `headless.outbox` の `undelivered` のメッセージを再送するか (send と同じく画像も送ります。send と同じ条件で断り、そのときは残ります。
  書き込めたら outbox の新しいメッセージになります)、消します。`undelivered` でない id は 404 です。

## Desk の規則、やることリスト、スケジュール、出来事 {#desk-lists}

- `GET /api/orchestrators/:name/rules` — orchestrator の規則 `{ local, rev, editable, builtin }` を返します。`local` はその
  `local.md` (無ければ `""` で、`rev` も `""`)、`rev` は保存のときにその内容を指す名前、`builtin` はその orchestrator が受け取る
  同梱の規則 (読むだけ) です。`editable` は、`local.md` が普通のファイルでないとき (シンボリックリンク、ディレクトリ) に `false` です。
  そのときは読まず (`local` も `rev` も `""`)、リンクの先も読みません。
- `PUT /api/orchestrators/:name/rules` `{"text": "…", "baseRev": "<rev>"}` — その `local.md` を保存し、
  `{"ok": true, "rev": "<新しい rev>"}` を返します。テキストは NUL を含まない UTF-8 です (違えば 400)。`\r\n` は `\n` にし、
  空でなく改行で終わっていなければ改行を足し、その結果が 64 KB までです。ファイルがまだ `baseRev` のときだけです
  (置き換える直前に見ます。その確認と置き換えの間にほかのプログラムが書いた変更は見えません)。違えば
  409 `conflict` と今の `local`、`rev` を返し、何も書きません。`local.md` が普通のファイルでなければ 409 `not_editable` です。
  置き換える前の内容は、その Desk のディレクトリの `backups/local.md/` に残します。リクエストが指すのは orchestrator で、パスではありません。
  ほかのファイルをこの方法で読んだり書いたりはできません。
- `DELETE /api/orchestrators/:name/todos/:id` — その Desk のやることリストの項目を済みにします。動いている
  Desk は `[yoicks] to-do done by the user: <text> (<agent>, <url>)` で起こされます (3 秒以内の分は
  1 通にまとめます。止まっている Desk には伝えません)。`?dismiss=1` を付けると、済みにせずに外します (Dismiss)。
  その行は `[yoicks] to-do dismissed by the user: <text> (<agent>, <url>)` で、orchestrator はそこから次の作業を
  しません (`dismiss` がほかの値なら 400)。その項目が無ければ (すでに済みにした・外した、またはその orchestrator
  が完了にした) 404 になります。
- `PATCH /api/orchestrators/:name/todos/:id` `{"due": 1795910400000}` — 項目をスヌーズします。`due` をその時刻
  (ms。先の時刻で 1 年以内。そうでなければ 400) にするので、そのときまで Later に移って Needs you の数から外れ、
  その時刻にもう一度期日が来ます (orchestrator が確かめてから、1 回だけ知らせます)。orchestrator には伝えません (読むリストに期日が出ます)。その項目が無ければ 404 になります。
- `POST /api/orchestrators/:name/schedules/:id/run` — スケジュールをいま動かします (アプリの **Run now**)。`config.json` にある形のまま、時刻も 1 時間の上限も待たずに動かし、
  終わってから `{"ok": true, "result": { at, ok, text }}` を返します (したこと: 失敗、確認が何も出力せず何も送らなかった、メッセージを送る途中のどれか。確認の出力は、新しいかどうかにかかわらず、確認の最初の 1 回でも全部送ります)。
  Desk が動いていなければ 409 `not_running`、止めてあれば `off`、ブリッジが動かせなければ `problem`、コマンドがあなたの承認待ちなら `approval`、前の回のメッセージが届く途中なら `pending`、
  前の回がまだ動いていれば (確認の途中なら) `busy`、ファイルが JSON のオブジェクトでなければ `config_unreadable` です。Desk かスケジュールが無ければ 404 です。
- `GET /api/orchestrators/:name/activity` — その Desk の出来事のログ (話題の一覧が、最後に見た後に動いた話題を知るために読みます) を返します: `{ events: [{ id, at, kind,
  text, agent, url, detail, due, count, since, notice, toolUse, topic }], more }`。新しいものが先で、多くて 100 件です (`more` は、もっと古いものが
  あることを示します。それは `?before=<最後のものの id>` で読めます。`before` が数でなければ 400 です)。ブリッジが、それぞれ起きたところで
  書き留めます (多くはチャットに出ないものです)。Desk の `state/activity.json` に、7 日以内の新しい 500 件まで残します。`id` はその Desk の中の
  通し番号 (後の出来事ほど大きい)、`at` は ms です。`agent` はそれが関わる worker (herdr の名前)、`url` はそのリンク、`notice` はそのことで
  Desk を起こした `[yoicks]` の行 (チャットに出ます)、`toolUse` はそのもとになった Desk の呼び出しの tool_use id (チャットではその呼び出しの後の投稿)、
  `topic` はそれが入る話題の slug で、無いものは `detail`、`due`、`since` と同じく `null` です。`count` は `schedule_quiet` 以外では 1 です。
  worker についての出来事に自分の話題が無ければ、その時点までに Desk の投稿の話題の行がその worker を最後に挙げた話題になります
  (同じ worker を挙げる話題は複数ありえます。それまでに無ければその後の最初の行、`worker_started` からは次の行の話題です)。`kind` ごとに:
  - `deployed`、`restarted`: ブリッジが起動しました。前の起動と違うビルドなら `deployed`、同じなら `restarted` です。`text` は web の BUILD
    (Settings → App version に出るもの。無ければ `dev`)、`detail` はブリッジの版と、ソースからのビルドならそのコミットです。
  - `worker_started` (`agent_start`。`text` はその目的、無ければタスクの 1 行目)、`worker_status` (`text` は `done`、`idle`、`blocked`。
    Desk が見張っている worker なら `notice` 付きで、最初のタスクが送られなかったものは `detail` が `task not sent`。そのアカウントのほかの
    エージェントが `blocked` になったものは `notice` 無し)、`worker_ended` (そのアカウントの名前のあるエージェントのうち、エージェントか
    ペインが無くなったもの)、`worker_answered` (利用者がアプリからその質問かプロンプトに答えました。`text` は質問、`detail` は答え)、
    `worktree_removed` (`text` はそのパス、`agent` はそこで Desk が見張っていた worker)、`report` (Desk の投稿のうち、
    話題の行に要約があるもの。`text` は要約、`topic` はその話題、`agent` は最初の worker (計画なら無し)、`detail` は複数の worker を
    挙げていればその全部、`url` は投稿の最初の github.com の PR。古いスレッドの行なら `topic` はその worker の話題)。
  - `todo_added`、`todo_cleared` (Desk が項目を足した、または済みにした。`toolUse` 付き)、`todo_done`、`todo_dismissed` (利用者がした。
    Desk に伝えたときは `notice` 付き)、`todo_snoozed` (`due` は新しい期日)、`pr_merged`、`pr_closed` (期日が来た項目の PR が merge か close
    されていて外したもの)。`text`、`agent`、`url`、`topic` は項目のものです。
  - `schedule_woke` (`detail` は見つけたもの、`notice` はそのメッセージの 1 行目)、`schedule_quiet` (何も見つけなかった回。同じスケジュールの
    そういう回は、間にそういう回しか無ければ 1 つにまとめ、`since` からの回数を `count` にします。まとめるときはその出来事を
    そのまま数え直すので、`id` は変わらず、`last` も動きません)、`schedule_failed` (`detail` はその理由。
    通知と同じく、同じ失敗は 1 日 1 回)。`text` はスケジュールの名前です。
  - `question_asked`、`question_answered` (`detail` は答え)、`question_deferred`、`question_dismissed`: Desk 自身の質問 (AskUserQuestion)
    です。`text` はその質問、`toolUse` はその呼び出しのものです。
  - `auto_compact`: ブリッジが Desk に早めの `/compact` を送りました ([早めの compact](../guide/desk#auto-compact)。結果はチャットの区切り線に出ます)。`text` はそのときの
    コンテキスト (`<n> tokens`)、`detail` はしきい値 (`past <n>`) です。
- `GET /api/orchestrators/:name/topics` — Desk のトランスクリプト全体にある話題です。話題の一覧は、これをチャットの話題と合わせて出します
  (チャットはトランスクリプトの新しい部分しか読み込みません)。`{ topics: [{ slug, summary, last, workers, parent }] }` で、最初に出てきた順です。
  Desk の投稿の話題の行から読みます (サブエージェントのものは Desk 自身のものではありません。要約が無く、隠し行だけの投稿は、チャットに出ないので読みません)。`summary` は最後に付いた要約
  (無ければ `""`)、`last` は最後の投稿の時刻 (ms。わからなければ `null`)、`workers` は行に挙がった worker で、最初に挙がった順です。
  `parent` は [parent の行](../guide/desk#topics)が最後に名指した slug (無ければ `""`) で、書かれたままです。自分自身、枝、一覧に無い話題のこともあります。
  ブリッジはトランスクリプトを一度だけ全部読み (起動の後と、Clear で新しいトランスクリプトになった後)、その後は増えた分だけを読みます。
  まだトランスクリプトの無い Desk では空です。
- `GET /api/orchestrators/:name/topics/:slug[,:slug…]` — その話題の投稿です。複数を挙げると (話題とその枝)、合わせて返します。
  `{ items: [{ kind: "assistant", text, sidechain, ts }] }` で、投稿された順です。チャットが Desk 自身の投稿を出すときと同じく
  1 投稿ずつ (話題の行から) で、合わせて新しいメッセージ 300 件分です。無い話題のものは入りません。
- `GET /api/orchestrators/:name/pages` — その Desk の [HTML のページ](../guide/desk#pages)を、最後に更新した順に返します (30 日を過ぎたものは入りません):
  `{ pages: [{ id, title, at, until, versions: [{ n, at }] }] }`。`at` は最後の更新、`until` は消える時刻 (ms) で、`/page/<id>` でそのページが開きます。`versions` は新しい順で、前の版は `/page/<id>/<n>` で開きます。
- `DELETE /api/orchestrators/:name/pages/:id` — その Desk のページを、すべての版ごと消します。元には戻せません。
  `{ "ok": true }` を返します (もう無いときも同じです)。`id` が 16 進 32 桁でなければ 404、ファイルを消せなければ 500 `failed` です。
- `POST /api/orchestrators/:name/activity/seen` `{"id": 12}` — 利用者がその Desk の出来事をそこまで見たことにします。State の
  `activity.seen` をそれにし (前より古くはせず、`last` は越えません)、`seenAt` を今にします。`id` が 1 以上の整数でなければ 400 です。
  `{"read": {"at": 1795478403000, "n": 2}}` なら、その Desk のチャットをその投稿まで読んだことにし、`activity.read` をそれにします
  (前より古くはしません)。どちらかが 1 以上の整数でなければ 400 です。

## 設定とブリッジ {#config}

- `GET /api/config` — Settings と Desk の設定のために、`config.json` と Desk のディレクトリの内容を返します (Desk はそれぞれの `desk.json` と [`env.json`](./config#env-json) のとおりで、`desk_order` の順です): `{ rev, problem, restartNeeded, listen: { host, port, hostFrom,
  portFrom }, publicUrl, notifyUrl, canary, orchestrators: [{ name, label, claudeConfigDir, codexHome, otherEnv,
  problem, schedules, repos, autoCompact, color, templates }], launchProfiles: [{ name, argv, builtin }], timezone, home }`。値はファイルのもので、動いているブリッジのものではありません。
  `restartNeeded` (State の `configStale`) が、両者の違うキーです。`listen` はブリッジがいま待ち受けているアドレスで、
  それぞれ `env`、`config`、`default` のどれから来たかが付きます。ブリッジの外に出ないものが 2 つあります。`notify_url`
  (`notifyUrl` は `null` か `{ origin }` で、スキームとホストだけ) と、`CLAUDE_CONFIG_DIR` と `CODEX_HOME` 以外の `env` の値
  (`otherEnv` は名前だけ) です。`problem` はアプリからファイルを編集できない理由 (編集できれば `""`)、
  orchestrator の `problem` は Start が断ることや、おかしく見えることです。orchestrator の `templates` は、その orchestrator 向けに埋めた、ブリッジ組み込みの
  出発点のスケジュールです (`[{ key, label, about, fields }]`。`fields` はスケジュールと同じ形で、同じ `id` のものがすでにあれば `id` は `""`)。
  orchestrator の `schedules` は、アプリが編集する形の
  [スケジュール](../guide/schedules)です: `[{ id, label, enabled, at, every, days, between, tz, command, wakeOn, prompt, problem, pending }]`
  (`every` のものは `at` が `""`、`at` のものは `every` が `0`、一日中なら `between` が `null`、毎日なら `days` が `[]`、`problem` は動かない理由で、動くなら `""`。
  `pending` は、Desk が設定した `command` があなたの承認を待つ間だけあり、そのコマンドの SHA-256 (16 進) です。承認するまで何も動きません)。
  `timezone` は PC のタイムゾーンで、`tz` の無いスケジュールはこれで動きます。orchestrator の `repos` は、ブリッジが読んだ形のリポジトリです
  (絶対パス。先頭の `~` は展開し、同じものは 1 つだけ)。orchestrator の `autoCompact` は、読んだ形の `auto_compact` です (トークン数。`0` は止めている)。`color` はその `color` です (`""` は色なし)。`home` はブリッジのホームディレクトリで、アプリはその下のパスを `~/…` と表示します。
- `PATCH /api/config` `{"baseRev": "<rev>", "canary"?: bool, "publicUrl"?: string, "orchestrators"?:
  [{"name", "label", "claudeConfigDir", "codexHome", "env"?: {"<NAME>": "<値>" | null}, "repos"?: ["<パス>", …], "autoCompact"?: <トークン数>, "color"?: "<色>"}], "launchProfiles"?: {"<名前>": ["<argv>", …] | null}}`
  — `config.json` (Desk の並び順は `desk_order`) と各 Desk のディレクトリに保存し (その `desk.json` と、環境変数は `env.json` に)、
  `{"ok": true, "rev": "<新しい rev>", "restartNeeded": [...]}` を返します。
  省いたキーはそのまま残ります。ほかのキーは設定できません (400)。`host`、`port`、`notify_url` です。
  `publicUrl` は http(s) のアドレスで、ユーザー名、`?`、`#` を含められません (`""` は「なし」)。
  `orchestrators` はすべての Desk を順番に並べたものです。同じ名前の項目は、ファイルにあるほかの内容
  (フォームの知らないキー、名前を挙げなかった `env`) をそのファイルに残します。新しい名前にはディレクトリを作り、省いた名前は外します。外した Desk の[ディレクトリ](./files#desk-dirs)は先に `removed/` に移ります (動いている間は 409 `running`。移せなければ何も書きません)。ブリッジの起動後に外した名前は、再起動するまで戻せません (409 `restart_first`)。ディレクトリが既にあって Desk のものでない新しい名前も追加できません (409 `exists`)。
  パスは `""` (未設定) か、`/` か `~/` で始まるものです。
  項目の `env` は、ほかの変数への変更です。値を書けば設定 (置き換え)、`null` なら取り除き、名前を挙げなかった変数はそのままです。
  値は書き込まれるだけで、どの応答にも戻りません。Start が断る変数 (`ANTHROPIC_*`、`CLAUDE_CODE_USE_*`、`AWS_BEARER_TOKEN_BEDROCK`、`HOME`、`XDG_CONFIG_HOME`) と、
  orchestrator に渡らない変数 (`TERM`、`HERDR_*`) の設定は 400 です。取り除くことはできます。
  項目の `repos` は、そのリポジトリすべてを順番に並べたものです (`[]` はなし、省けばそのまま)。30 個まで、どれも `/` か `~/` で始まります
  (ファイルにある同じディレクトリは、ファイルの書き方のまま残ります)。これは再起動が要りません。
  項目の `autoCompact` は `0` (止める) か 50000 以上の整数です (省くか、ブリッジがいま読んでいる値と同じなら、ファイルの書き方のまま残ります。150000 ならキーを取り除きます)。すぐに効きます。
  項目の `color` は `""` (色なし。キーを取り除きます) か、`red`、`orange`、`lime`、`green`、`cyan`、`blue`、`violet`、`pink` のどれかです
  (ほかの値は 400、省けばそのまま)。すぐに State に出ます。
  `launchProfiles` は `launch_profiles` への変更で、名前ごとに書きます。argv を書けば設定 (置き換え。その項目のほかの内容は残ります)、
  `null` ならファイルから取り除き (組み込みのものは元に戻ります)、名前を挙げなかったプロファイルはそのままです。
  断るプログラムはありません。argv は 1〜64 個の、それぞれ 1 行の空でない引数で、最初の 1 つは 1 語 (herdr が起動するエージェントの種類。`claude`、`codex`…) です。
  名前は 1 行です (アプリは新しいものに英数字、`.`、`-`、`_` を求めます)。400 `invalid_params` は何が違うかを示します (`orchestrators[1].name: …`)。
  ファイルがまだ `baseRev` のときだけです (各 Desk の `desk.json` と `env.json`、Desk が増えたり無くなったりしたことも含みます。違えば 409 `conflict`。設定を読み直してください)。シンボリックリンクのファイルと、
  JSON のオブジェクトでないファイルは書きません (409 `not_editable`)。置き換える前の内容は状態のディレクトリの `backups/config.json/` と、その Desk の `backups/` に残し (モード 0600)、
  ログにはキー (`env` の変数と起動プロファイルは名前も) だけを書き (値は書きません)、変わったキーを herdr が PC に通知します。
  `"schedules": {"desk": "<名前>", "list": [ … ], "approve": {"<id>": "<ハッシュ>"}}` は 1 つの Desk のスケジュールの全部を順番に並べたもので、それぞれ `GET` の形から `problem` と `pending` を除いたものです
  (一覧に無いものはファイルから外します。アプリの知らないキーは残します)。ブリッジが動かせないスケジュールは 400 (`schedules.list[0].at: …`)、
  ファイルに無い Desk は 409 `not_found` です (ファイルに Desk が 1 つも無ければ、`default` の項目を作ります)。
  保存は次の 1 分から効き、再起動は要りません。ログと PC への通知には、スケジュールの id と、コマンドが変わったもの、取り除いたものがどれかだけが出ます (コマンドと指示の文は出ません)。
  `approve` は、Desk が設定したコマンドへのあなたの承認で、スケジュールの id とその `pending` の組です (その id でいま承認待ちのコマンドに当たらないもの、
  たとえば読んだあとで変わったものは 409 `not_found` で、何も保存しません。ほかのスケジュールの同じコマンドは承認待ちのままです)。そのままのコマンドは承認待ちのままで、アプリが新しく設定したり変えたりしたコマンドは承認待ちになりません。
  承認できるのはこれだけです。Desk の `schedule` ツールが設定したり変えたりしたコマンドは、また承認待ちとして保存します。
- `POST /api/bridge/restart` — ブリッジは stop のときと同じように終わり (orchestrator は止まり、あとで再開します)、
  同じプロセスで自分をもう一度起動して `config.json` を読みます。応答が先に返ります。`config.json` が JSON のオブジェクトで
  なければ 409 `config_unreadable` (ブリッジは既定値で起動してしまいます)。ファイルが `host` か `port` を変えていれば
  409 `listen_changed`、バイナリが無くなっていれば 409 `no_binary` です。
