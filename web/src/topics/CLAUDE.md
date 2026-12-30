# web/src/topics

A running Desk's chat by topic: `Topics.tsx` (the bar over a filtered chat `TopicBar`, a PC's right pane `TopicsPane`,
the topbar's Topics ▾ `TopicsMenu`, a phone's drawer `TopicSheet`, its tabs `shared/Column.tsx`'s, their rows `useRows`, `TopicRow` and `Branches`, a
branch's link back `BranchedFrom`, the square `TopicMark`) and `activity.ts` (the Desk's activity log, for the news). What the user sees is
the docs' (`guide/desk.md#topics`); the tags the chat reads are rules.md's (`src/chat/CLAUDE.md`). Each file's header has
its rules.

## Where the topics come from

- The Desk's chat log publishes its items (`store.ts`'s `setDeskChat`, one at a time); `transcript/topics.ts`'s pure
  `topicItems` files every item, the user's untagged messages too (by the post they quote, else by what answers them;
  `pending` while unanswered), and `store.ts`'s `deskTopics` lists them once per items. `store.topic` is the filter, in
  memory only.
- The chat has only its transcript's tail (the bridge's 300 items, 2 MB at most), so `deskTopics` adds the whole
  transcript's topics from the bridge (`GET …/topics`, internal/app's `topics.go`; `readDeskTopics`, again at each
  reset of the chat log: an open, a reconnect, a Clear). Picking one the bridge has reads its posts and its
  branches' (`GET …/topics/:slug[,:slug…]`, one read for all, so the bridge gives them in the transcript's order; once per
  pick, again as a branch comes or goes, through `conversationItems`); those older than the tail's first are drawn first (`olderPosts`,
  in runs of their one topic, no chip: `bridgePosts`); only the Desk's posts are there. Only the latest read is taken (a
  reset drops the posts read before it, a Clear's old transcript's), and none for another Desk than the one on show. A
  to-do item's topic tapped while that read is on its way (`deskTopicsRead`) is looked for again once it is in, unless
  the user moved on meanwhile (`topicPicks`).
- A topic's parent is the last one its posts name, the tail's before the bridge's, which has it as written: only
  `deskTopics` resolves it (`transcript/topics.ts`'s `underParents`), over the whole list, as a parent may be in either
  part. So `TopicInfo.parent` is a topic of the list with none itself, and `useNews` puts the families together.
- **A picked topic is its family** (`transcript/topics.ts`'s `topicFamily`): its posts and its branches', a branch itself
  alone, always by the list as it is now, never as it was picked, so a post that moves a topic moves its posts, the older
  ones too, in or out of the open view at once. The chat's items, the bar's count, the older posts and the look (`lookAt`)
  all go by it; what is sent from there names the topic picked (a suggestion: its post's).
- `> Reading: <slug> — <summary>` (`transcript/quotes.ts`'s `topicLine`/`parseTopic`; an older `> Topic:` reads alike)
  is a hint rules.md has the Desk weigh, never the message's topic: `topicItems` files it by what it quotes (of posts alike, the one in that topic) or its answer. The empty
  composer says `About # <slug>…`; nothing else shows it, not the sent message, its Reply or its Copy (`withoutTopic`, a `Not sent` one's too).
- **A filtered chat looks it at a glance**, in words too: the bar filled with the topic's color (AA for its white words:
  `theme.test.ts`), a frame of it round the chat (style.css's `[data-topic-on]`, set by `ChatLog.tsx`), and at the chat's
  end, for newer posts it hides, `N newer in # <slug> · Show all` (`Newer`, in place of a `Gap`).

## The traps

- **A topic's color** (`shared/topic-colors.ts`, one of `theme.ts`'s ten `TOPIC_COLORS`, each 3:1 on every surface it
  sits on: `theme.test.ts`) is given by this browser as a Desk's chat first shows it (`colorTopics`, which `setDeskChat`
  runs before its emit, so it is there before anything draws it), keyed by slug alone, and kept (`herdr_topic_colors`,
  the latest 300; the chat on show's never dropped). One never given (a to-do item's, an older one the bridge listed)
  shows its hash's meanwhile, so those never crowd the kept 300.
- **`TopicMark` is a square** (round is an agent's status), `aria-hidden`, before the topic's name, never in its place
  (`data-topic-mark`); the bar, filled with the color, has none. In the lists and a post's head nothing round goes before a name: a status's dot comes
  after it, and news is the time's pill (`When`), as a dot of its blue read as working.
- **The PC's pane** (`#topics-pane`) is a third column of `#app`, under the topbar, while the Desk on show runs, its list once its chat is
  on show (no column coming and going as a Desk loads); `inert` under an overlay; the toasts sit left of it. Its width:
  `shared/Resize.tsx`'s `PANELS.topics`, under the right pane's old key `herdr_thread_w`; folded, `herdr_topics_folded`,
  its strip has a button for the topics and one for the pages (the last takes the rest: no dead end), and only then Topics ▾
  is in the topbar. Under the topics, the Desk's pages (`pages/Pages.tsx`), as behind the drawer's
  second tab: the two share the height by CSS alone (`max-h-max` on both, each growing by its share, half unless
  `PANELS.split`'s handle set `--topics-share`), so what each draws must be in its flow.
- **The news** (`When`'s pills): closing a list is the user's look (`markSeen`, the bridge's mark per Desk), so they
  stay while it is open; the pane, never closed, has its head's `n updated` for that look, and the topic on show is looked at on this
  device alone, its branches with it (`lookAt`, `herdr_topics_looked`, dropped once the Desk's mark passes it).
  `activity.ts` reads the newest page of events, one read at a time, again whenever the State's `activity.last` changes;
  `topicNews` leaves out the user's own answers and to-do ticks. The pages' is this browser's alone (`useNewPages`,
  `herdr_pages_seen`): their list on show is the look, so an open pane never says one is new, the first of the list.
- **The bar that ties a family** (`data-topic-tie`) is drawn by each row to its own edges: nothing (a gap, a margin, a
  divider) but the line that opens them (`Branches`, which draws its part) may come between a topic's row and its
  branches'.
- **Shut branches** (`useRows`): what is open follows the topic on show; a tap on a line holds until the next pick, in that
  list's memory alone. Only the rows go: the counts (`n updated`, a phone's corner), the order and the looks read the
  whole list (`useNews`), and a row's new mark needs its part on the line too, for the branches with no row (`hidden`).
- **A worker may be in several topics** (a parent and its branch), so the first that has it is a last resort, not its topic:
  an event's is the bridge's to say (its `topic`, as of the event), a worker's latest is `Topics.now` (`openWorker`).
