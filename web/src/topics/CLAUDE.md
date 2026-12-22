# web/src/topics

- **Topics** (`Topics.tsx`): the Desk's chat log (`createChatLog`'s `deskName`) publishes its items (`store.ts`'s `setDeskChat`, one at a time,
  emit), `transcript/topics.ts`'s pure `topicItems` files every item (a thread tag's workers are topics too: each the one a topic tag
  last put it under, else its own name; the user's messages by the post they quote, else by what answers them, one quoting a
  worker in its topic while no answer gives one; `pending`: unanswered, no worker quoted), `store.ts`'s `deskTopics` once per items, `store.topic` the filter (in memory; the Desk's composer says it was
  read, `> Reading: <slug> — <summary>` after the quote, `topicLine`/`parseTopic` (an older `> Topic:` line read alike): a
  hint rules.md has the Desk weigh, never the message's topic, which its answer gives; nothing over the composer or in the sent message
  shows it, `ChatItem.tsx`, nor in its Reply or
  its Copy, `withoutTopic`, a `Not sent` one's too); a run's head (`TopicRun`) or a chip on a post in several topics (`TopicChip`) filters the chat in place (`Items`: a `Gap` line per run of the rest),
  and so does a worker's name (`Workers.tsx`'s `useWorker`: the topic of it its item is in, `ItemOf`; nav.ts's `openWorker`,
  a to-do item's too: its latest; filtered to it already, or none, the agent itself,
  `openAgentNamed`), `TopicBar` over it (Show all, Escape; its workers open the agent), on a PC the right pane
  (`TopicsPane`, `#topics-pane`: a third column of `#app` while the Desk on show runs, its list once its chat is on show
  (no column coming and going as a Desk loads), `inert` under an overlay, toasts left of it;
  Everything on top, a pick filters, again shows all, the one on show `aria-current`; its left edge `shared/Resize.tsx`'s
  handle, `PANELS.topics`, 280–560px, 360 by default, under the right pane's old key `herdr_thread_w`; ⇥ folds it to a 44px
  strip, `herdr_topics_folded`, and only then is Topics ▾ in the topbar), on a phone a sheet (a `RowSheet`) from the topbar's Topics (`TopicsButton`, a running Desk's, beside Needs you), each list last updated first (`useNews`: a topic's newest event in the Desk's activity log or its
  latest item, whichever is later) with a dot (`NewDot`, `data-topic-new`) on each updated since the user's last look (an
  event after the State's `activity.seen`; none before a first look), and one on Topics ▾ while any is (a phone's Topics counts them);
  closing the list is that look (`markSeen`: the menu's `onClose`, the sheet's close), so the dots stay while it is open;
  the pane, never closed, has its head's `n updated` for that look (and is it, a Desk's first, as it first shows one never
  looked at), and the topic on show is looked at, on this device alone (`lookAt`, `herdr_topics_looked`: each topic's
  newest event id then, dropped once the Desk's mark passes it).
- The chat has only its transcript's tail (the bridge's 300 items, 2 MB at most): `store.ts`'s `deskTopics` lists the topics
  of the whole of it too, the bridge's (`GET …/topics`, internal/app's `topics.go`; `readDeskTopics`, as the Desk's chat log
  resets: an open, a reconnect, a Clear), each one the tail lacks after those it has, with its summary, time and workers
  (one it has takes the bridge's summary where its own items give none; its workers stay the tail's, whose latest topic a
  worker's name opens); so the lists, a to-do item's topic (`openTopic`: one tapped while that read is on its way,
  `deskTopicsRead`, looked for again once it is in: the last such tap, unless a topic was picked or left, `topicPicks`, or
  the screen changed meanwhile) and a worker's (`openWorker`) find
  it. Picking one the bridge has reads its posts (`setTopic`: `GET …/topics/:slug`, through `conversationItems`, once per
  pick; a reset reads them again under those on show), and the filtered chat draws those older than the tail's first item
  with a time (`olderPosts`) first, in its run (no chip: `bridgePosts`; a worker's name on one is in that topic), an empty
  tail too, the chat taken to its end as they first come (a pin following them read again); the bar counts them. Only the
  Desk's posts: the user's messages and notices of that time are not in it. Only the latest read of each is taken (`lists`,
  `reads`: a reset drops the posts read before it, a Clear's old transcript's), and not one for another Desk than the one
  on show.
- A topic's color (`shared/topic-colors.ts`, one of `theme.ts`'s `TOPIC_COLORS`, ten of Mantine's hues, each 3:1 on white
  and on every dark surface it sits on, `theme.test.ts`): given by this browser as a Desk's chat first shows it
  (`colorTopics`, from `store.ts`'s `deskTopics`, which `setDeskChat` runs before its emit, so it is there before anything
  draws it: the topics in the order they came, each new one the color fewest of them have, a tie the first from its
  hash's on, FNV-1a; the same chat gives the same colors seen at once or topic by topic; keyed by slug alone, so a
  slug another Desk's chat colored first keeps that color) and kept, `herdr_topic_colors`, the
  latest 300 (the chat on show's never dropped); one never given (a to-do item's, its chat not on show; an older one the bridge listed, so they never crowd the kept 300) its hash's meanwhile. `TopicMark`, a small square
  (round is an agent's status, or news), aria-hidden, `data-topic-mark` its color, before its name, never in its place:
  in `Slug` (a run's head, the bar, the pane, Topics ▾), on a post's chip (`chat/Workers.tsx`'s `TopicChip`), on the
  sheet's rows and on a to-do item (`todos/Todos.tsx`). In the chat, each run of items of one topic alone is drawn along a
  bar of its color under its `Slug`, a tap on which filters as a chip does (`chat/ChatLog.tsx`'s `runs` and `TopicRun`,
  `data-topic-run`; the peek's items too); an item in no topic, or in several, is drawn as it is, a post in several with
  a chip per topic (`ThreadHead`; a post in one has none, its run names it).
- `activity.ts`, the Desk's activity log (internal/activity) as the app reads it (the Desk on show's newest page of events, read as it mounts and again
  whenever `last` changes, one read at a time; `topicNews`, pure: each topic's newest event, by its `topic`, else its
  worker's, the user's own answers and to-do ticks left out; `markSeen`), which `Topics.tsx` reads for its dots.
