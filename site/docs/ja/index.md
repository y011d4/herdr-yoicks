# yoicks とは

*Yoicks! And away.*

yoicks は、たくさんのコーディングエージェントを、そのうちの 1 つを通して同時に動かすための
[herdr](https://herdr.dev) プラグインです。仕事は **orchestrator** に渡します。**Home** で話しかける Claude Code の
エージェントで、残りを並行して進めます:

- **ワーカーを起動します。** タスクごとに 1 つ (`agent_start` ツール)。どれも新しい herdr のタブで動き、同じリポジトリで
  ほかと並行してコードを変更するものは、リポジトリの隣に作る専用の git worktree (`<repo>-wt-<branch>`) で動きます。ワーカーが終わると、ブリッジはそのために
  開いたタブを閉じます。worktree のワーカーのタブは、ブランチがマージされて `worktree_remove` が worktree、
  タブ、ブランチを消すまで残ります。
- **ワーカーを追いかけます。** ワーカーが終わるか、答えを待って止まると orchestrator が起き、結果を読んで次のタスクを
  渡すか、ワーカーが何を待っているかをあなたに伝えます (答えるのは、そのワーカーのペインです)。
- **あなたが要るものだけを持ってきます。** Home の **Needs you** に、そのアカウントの止まっているエージェントと
  orchestrator 自身の質問が並びます。orchestrator は、PR のマージ、ログイン、判断など、
  あなたにしかできないことを[やることリスト](./guide/home#todos)に残し、期日が来たらそれぞれ一度だけ知らせます。
- **マージの先まで進めます。** やることリストを見張る[スケジュール](./guide/schedules#pr-merges)を足すと、orchestrator は
  そこにある PR のマージに気づき、そのリポジトリでのデプロイを自分の rules が許していればデプロイし、
  ワーカーを片付けます。
- **自分のアカウントの中だけで動きます。** orchestrator が見て動かせるのは、自分の Claude アカウントのエージェント
  だけです。仕事用と個人用の Home を分けておけます ([orchestrator](./guide/orchestrators))。

## 全体の構成 {#in-your-hand}

プラグインは、PC の herdr の横で、小さなローカルブリッジサーバー (Go のバイナリ) を動かします。ブリッジは、スマホや
PC のブラウザにアプリ (モバイル向けの PWA) を配信し、Home ごとの orchestrator をブリッジ自身の `claude -p` として
動かします。アカウント不要・クラウド不要・サードパーティサービス不要で、すべてが自分のマシンの中で完結します。
スマホからの経路 (リバースプロキシ、トンネル、VPN) は自分で選びます。

```
スマホや PC のブラウザ: アプリ (PWA)
   │  スマホ: リバースプロキシ / トンネル / VPN 経由の HTTPS
   │  PC: http://127.0.0.1:8390 にそのまま
   ▼
ブリッジ (yoicks、PC。既定は 127.0.0.1:8390) ─── Home ごとの orchestrator (claude -p)
   │  herdr の unix ソケット
   ▼
herdr ─── ワーカー (それぞれ自分のペインで)
```

### 用語 {#terms}

| 用語 | 何か |
| --- | --- |
| **ブリッジ** | PC で動く yoicks のサーバー。herdr とソケットで話し、アプリを配信し、orchestrator を動かします |
| **アプリ** | ブリッジが配信する PWA。スマホや PC のブラウザで使います |
| **Home** | 1 つの orchestrator と話す場所。`config.json` の `orchestrators` の 1 項目です (1 つも無ければ `default` という Home が 1 つ) |
| **orchestrator** | Home の向こうの Claude Code。ブリッジが `claude -p` として動かし、仕事をワーカーに渡します |
| **ワーカー** | orchestrator がタスクのために起動したエージェント。herdr の自分のタブで動きます |
| **エージェント** | herdr のペインで動くコーディングエージェント (Claude Code、Codex など)。ワーカーも、自分で起動したものも含みます |
| **アカウント** | Claude のアカウント。`CLAUDE_CONFIG_DIR` で見分けます。Home が見て動かせるのは、自分のアカウントのエージェントだけです |

まず [インストール](./guide/install)、次に [はじめての Home](./guide/start) へ。
