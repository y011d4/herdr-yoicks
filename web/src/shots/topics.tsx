/** A Desk's topics: the chat filtered to one, the PC's pane and menu, a phone's sheet. */
import { setDeskChat, setTopic } from '../shared/store.ts';
import { setTopicsFolded, showTopicList, TopicBar, TopicSheet, TopicsMenu, TopicsPane } from '../topics/Topics.tsx';
import { conversationItems } from '../transcript/conversation.ts';
import { $, Chat, type Shot, shown, tap, transcript } from './kit.tsx';

/** work's chat on show with topics at their longest (the fixture's long-topics), LONG_TOPIC its first */
const longTopics = async (): Promise<void> =>
  setDeskChat({}, { desk: 'work', items: conversationItems(await transcript('long-topics')) });
const LONG_TOPIC = 'config-loader-rewrite-with-every-old-format-test';

export const topicsShots: Shot[] = [
  // a Desk's chat of five topics interleaved (the fixture's topics-interleaved): each run of one topic along its color's
  // bar under its name, no two of them alike; a talk in no topic, and a message both posts after it answer, as they are
  {
    name: 'chat-topics',
    sizes: ['phone', 'pc'],
    draw: async () => (
      <Chat desk deskName="personal" items={conversationItems(await transcript('topics-interleaved'))} />
    ),
  },
  // the same filtered to a topic (a post's chip: work's flaky-test, its thread tags' worker): the bar over it, the topic's items, a
  // line for each run of the rest; and a PC's right pane of its topics, last updated first, a dot on review's (its event after
  // the Desk's mark: the fixture's activity), flaky-test picked; folded, a strip at the window's edge, Topics ▾ open then
  {
    name: 'chat-topic',
    sizes: ['phone', 'pc'],
    before: () => setTopic('work', 'flaky-test'),
    act: () => shown('[data-topic-bar]'),
    draw: async () => (
      <>
        <TopicBar desk="work" />
        <Chat desk deskName="work" items={conversationItems(await transcript('hl:work'))} />
      </>
    ),
  },
  {
    name: 'topics-pane',
    sizes: ['pc'],
    pc: 360,
    height: 560,
    before: () => setTopic('work', 'flaky-test'),
    act: () => shown('#topics-pane [data-topic-new]'),
    draw: async () => (
      <>
        <TopicsPane desk="work" covered={false} />
        <div style={{ display: 'none' }}>
          <Chat desk deskName="work" items={conversationItems(await transcript('hl:work'))} />
        </div>
      </>
    ),
  },
  {
    name: 'topics-strip',
    sizes: ['pc'],
    pc: 44,
    height: 320,
    before: () => setTopicsFolded(true),
    act: () => shown('#topics-pane[data-folded] [data-topics-new]'),
    draw: async () => (
      <>
        <TopicsPane desk="work" covered={false} />
        <div style={{ display: 'none' }}>
          <Chat desk deskName="work" items={conversationItems(await transcript('hl:work'))} />
        </div>
      </>
    ),
  },
  {
    name: 'topics-menu',
    sizes: ['pc'],
    pc: 420,
    before: () => setTopicsFolded(true),
    act: () => tap('[data-action=topics]', '[data-topics] [data-topic-new]'),
    draw: async () => (
      <>
        <TopicsMenu desk="work" />
        <div style={{ display: 'none' }}>
          <Chat desk deskName="work" items={conversationItems(await transcript('hl:work'))} />
        </div>
      </>
    ),
  },
  // the same at their longest (the fixture's long-topics): each cut short or wrapped within its box, never past it: the bar
  // and a post's head (a PC's in the chat's narrowest column, the Desk's beside it widened: style.css), the right pane at its
  // narrowest, the menu, a phone's sheet
  {
    name: 'topic-long',
    sizes: ['narrow-phone', 'phone', 'pc'],
    pc: 336,
    before: () => setTopic('work', LONG_TOPIC),
    act: () => shown('[data-topic-bar]'),
    draw: async () => (
      <>
        <TopicBar desk="work" />
        <Chat desk deskName="work" items={conversationItems(await transcript('long-topics'))} />
      </>
    ),
  },
  {
    name: 'topics-pane-long',
    sizes: ['pc'],
    pc: 280,
    height: 560,
    before: () => setTopic('work', LONG_TOPIC),
    act: () => shown('#topics-pane'),
    draw: async () => {
      await longTopics();
      return <TopicsPane desk="work" covered={false} />;
    },
  },
  {
    name: 'topics-menu-long',
    sizes: ['pc'],
    pc: 420,
    before: () => setTopicsFolded(true),
    act: () => tap('[data-action=topics]', '[data-topics]'),
    draw: async () => {
      await longTopics();
      return <TopicsMenu desk="work" />;
    },
  },
  {
    name: 'topics-sheet-long',
    sizes: ['narrow-phone', 'phone'],
    before: () => {
      setTopic('work', LONG_TOPIC);
      showTopicList(true);
    },
    draw: async () => {
      await longTopics();
      return <TopicSheet desk="work" />;
    },
    act: () => shown('[data-topic-sheet]'),
    clip: () => $('.row-sheet-content'),
  },
];
