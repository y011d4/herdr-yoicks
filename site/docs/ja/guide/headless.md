# Home の動き方

どの Home の orchestrator も、herdr のペインの中のエージェントではなく、ブリッジ自身の `claude -p` として動きます (Claude のサブスクリプションでのみ動きます。ブリッジは API キーでの課金を断ります)。
Home の **Start** で起動し、セッションを再開します。
そのあとは **Stop** まで動き続け、ブリッジの再起動ではセッションを再開し、落ちたときは起動し直します (10 分以内に 4 回目に落ちると、警告を出して止まったままになり、もう一度 **Start** するまで動きません)。
Home はその orchestrator とのチャットです。
作業中にもメッセージを送れます。
"doing now" の行の ■ で中断できます。
質問には回答パネルが出ます (後回しにもできます: [質問](#questions))。
ステータスバー (PC ではいちばん上のバー) には、使用量 (`5h · 7d · fable · ctx`。fable は Fable で動いている間だけ。タップすると、各上限がリセットされるまでの残り時間と時刻が出ます。各上限はブリッジの再起動や Clear のあとも、リセットされるまで表示されます)、動いているモデル (Claude Code の `/model` の一覧から選ぶと、ターンの合間に、または次の起動から切り替わります)、起きた問題が表示されます (役に立つときは **■ Interrupt** か **Clear** のボタンが付きます)。
**⋮** にある **Compact…** (**Clear (fresh session)…** と **Stop…** も同じメニューにあり、動いている間だけ出ます。その上の **Rules…** は [`local.md` の編集](./orchestrators#rules)で、止まっていても出ます。ターンの合間だけ。要約に残してほしいことを任意で書けます) は、Claude Code の `/compact` をその場で実行します。
セッションは要約から続き、"doing now" の行に `compacting…`、終わると `compacted: ctx 64% → 12%` と出ます。
コンテキストの 70% 以上を使うと、ctx がオレンジになり、⋮ に小さなオレンジの点が付きます。提案だけで、自動では実行しません (上限の近くでは Claude Code が自分で compact します)。
チャットには、compact で会話が区切られた位置に `[yoicks] compacted` と出ます。
また、あなたのためのやることリスト (`todo` ツール) を持ち、Home の "Needs you" の下に出します。
マージする PR、ログイン、まだ伝えていない判断など、あなたにしかできないことです。
それぞれ期日が来たときに一度だけ知らせます。項目をタップするとメニューが開きます。**Mark done** で済みにすると Home に伝わり、orchestrator はその次の作業に移ります (止まっている Home には伝えません)。**Snooze…** は後回しにします。1 時間後、3 時間後、今夜 (18:00)、明日の朝 (9:00)、または好きな日時を選ぶと (プリセットにはそれぞれ実際の日付と時刻が出ます。午前 5 時より前は、まだ起きている人にとっての「明日の朝」、つまりその日の朝 9:00 です)、そのときまで Later に移って Needs you の数から外れ、その時刻に知らせとともに戻ってきます (Home には伝えません)。**Ask the orchestrator** を選ぶとその項目が (id 付きで) 入力欄に引用され、orchestrator に尋ねられます。**Dismiss** は、やらずにリストから外します。Home には不要になったと伝わり、orchestrator はそこから次の作業をせず、あなたが頼まない限り項目を戻しません (PR の項目を外してもマージ扱いにはならず、その PR はもう見張られません)。
スマホの Home の切り替えボタン (と PC の左のレールの行) には、そこであなたを待っているものの数が出ます。
PC で幅が 1280px 以上なら、Home の Needs you の代わりに、チャットの横のパネルに中身 (待っているエージェント、質問、やることリスト) と、ほかのエージェントが並びます。
herdr のペインも端末もありません。PC では、同じ Home をブラウザで開いてください。
アプリを閉じている間も知らせを受けるには、`notify_url` (ntfy) を設定します。

## 質問 {#questions}

orchestrator があなたに選択を求めると、Home の入力欄の上に回答パネルが出て、そのターンはそこで待ちます。
入力欄はロックされ、orchestrator を起こすはずの知らせ (ワーカーの完了、PR のマージ、済みにしたやることリストの項目) も、質問の後ろで待ちます。
答えるか、**Chat about this** で質問について書くか、後回しにできます:

- **Answer later** は質問を後回しにします。orchestrator には「保留 (deferred)」と伝わります (回答でも拒否でもありません)。orchestrator は答えに左右されない作業を先に進め、入力欄はまた使えるようになります。
  質問は入力欄の上に 1 行 (`⏳ Later: …`) で残り、Needs you の数にも入ったままです。
- その場にいなくても同じことが起きます。orchestrator を起こす知らせが来たとき、質問が出てから 1 分以上たっていれば、ブリッジが同じように質問を後回しにします。あなたが見ていない質問の後ろで、知らせが止まったままになることはありません。
  最初の 1 分の間は、知らせのほうが待ちます。すぐに答えれば、orchestrator が答えなしで先に進むことはありません。
  ちょうどパネルを操作しているときに後回しになっても、パネルは開いたままで、回答はそのまま届きます。
- その行をタップすれば、いつでも答えられます。回答は、質問を引用したあなたのメッセージ (`> Question: …` の下に回答) として orchestrator に届き、orchestrator はそこから続きを進めます。
  **Dismiss** は答えずに質問を取り下げ、orchestrator には回答が来ないことが伝わります。
- 別の質問が開いている間、後回しにした質問は 1 行のまま待ちます。先に、開いている質問に答えるか、それも後回しにしてください。

後回しにした質問は、セッションと同じく、Stop やブリッジの再起動をまたいで残ります。**Clear** (新しいセッション) で消えます。

## Claude Code の確認 {#checking-claude-code}


Home は、Claude Code の `claude -p` のストリームのうち、ドキュメントにない部分に頼っています。
init のキー、中断、権限のツール、transcript、使用量のイベントです。
ライブテストは、本物の `claude` を相手にこれらを確かめます。
haiku、使い捨てのディレクトリ、既定のアカウント (`CLAUDE_CONFIG_DIR` なし)、偽の herdr を使い、セッション 1 つと再開 1 回で、短いターンを 6 回ほど行います。
項目ごとに `PASS`/`FAIL` の行を表示し、終わると自分の `~/.claude/projects/` のエントリを消します。
このテストがバイナリに入ることはありません (`claudelive` タグ)。CI では vet だけを行います。

```bash
go test -tags claudelive -count=1 -run TestClaudeLive -v ./internal/bridge
```

`scripts/claude-canary.sh` は、link したチェックアウトからこのテストを定期的に実行し、結果を `<state dir>/canary.json` に書きます。
ブリッジは、このファイルを毎分読みます。
結果は state の `claudeCheck` に入ります (Settings の Connection にも出ます)。
確認が失敗すると、Home それぞれに警告が出ます。
"not verified" という版の警告は、最後の確認の結果も伝えます。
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
