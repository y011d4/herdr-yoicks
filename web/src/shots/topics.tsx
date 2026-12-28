/** A Desk's topics: the chat filtered to one, the PC's pane and menu, a phone's sheet. */
import { Modals } from '../app/Modals.tsx';
import { PageList, usePages } from '../pages/Pages.tsx';
import { PANELS, setWidth } from '../shared/Resize.tsx';
import { setDeskChat, setTopic } from '../shared/store.ts';
import {
  BranchedFrom,
  setTopicsFolded,
  TopicBar,
  TopicSheet,
  TopicsMenu,
  TopicsPane,
  topicList,
} from '../topics/Topics.tsx';
import { conversationItems } from '../transcript/conversation.ts';
import { $, alone, blur, Chat, type Shot, sheetRows, shown, size, tap, transcript, until } from './kit.tsx';

/** work's chat on show, the fixture's chat `id` */
const onShow = async (id: string): Promise<void> =>
  setDeskChat({}, { desk: 'work', items: conversationItems(await transcript(id)) });
/** the same with topics at their longest, LONG_TOPIC its first */
const longTopics = (): Promise<void> => onShow('long-topics');
/** the sheet once its other tab counts the Desk's pages */
const PAGES_TAB = '[data-topic-sheet] [role="tab"]:last-child';
const PAGED = `[data-topic-sheet]:has([role="tab"]:last-child[data-n])`;
/** the pane's topics alone, its heading gone: in a pane as tall as a PC's window, so none is cut where the pages begin */
const topicRows = (): Element | null => {
  const rows = $('#topics-list header + div');
  if (rows) $('#topics-list header')!.style.display = 'none'; // its height would push them
  return rows;
};
const TALL = 800;
/** work's pages all came since the user last looked */
const newPages = (): void => localStorage.setItem('herdr_pages_seen', '{"work":1}');
const LONG_TOPIC = 'config-loader-rewrite-with-every-old-format-test';
/** work's chat filtered to `slug` of the fixture's topic-family, under its bar and a branch's link back; there once `ready` is */
const familyShot = (name: string, slug: string, sizes: Shot['sizes'], ready: string): Shot => ({
  name,
  sizes,
  before: () => setTopic('work', slug),
  act: () => shown(ready),
  draw: async () => (
    <>
      <TopicBar desk="work" />
      <BranchedFrom desk="work" />
      <Chat desk deskName="work" items={conversationItems(await transcript('topic-family'))} />
    </>
  ),
});

function Listed() {
  const pages = usePages('personal');
  return pages && <PageList desk="personal" pages={pages} name />;
}
/** ticks the pages' first and third */
const tickTwo = async (): Promise<void> => {
  await shown('[data-page-list] [data-page]');
  await tap('[data-action="pages-select"]', '[data-page] input');
  for (const n of [1, 3]) $(`[data-page-list] [data-page]:nth-child(${n}) input`)!.click();
  await shown('[data-action="pages-delete"]:not([disabled])');
  blur();
};
const pagesSheet = async () => {
  setDeskChat({}, { desk: 'personal', items: conversationItems(await transcript('topics-interleaved')) });
  return <TopicSheet desk="personal" />;
};
const pagesTab = async (): Promise<void> => {
  await shown(PAGED);
  await tap(PAGES_TAB, '[data-topic-sheet] a');
};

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
  // line for each run of the rest; and a PC's right pane of its topics, last updated first, a pill on review's (its event after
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
    act: () => shown('#topics-pane:has([data-topic-new]) [data-pages-pane] a'),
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
    before: () => {
      setTopicsFolded(true);
      newPages();
    },
    act: () =>
      shown('[data-action="topics-unfold"]:has([data-topics-new]) + [data-action="pages-unfold"] [data-topics-new]'),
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
    place: true,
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
    height: TALL,
    clip: topicRows,
    before: () => setTopic('work', LONG_TOPIC),
    act: () => shown('#topics-pane [data-pages-pane] a'),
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
    layout: ['phone'],
    before: () => {
      setTopic('work', LONG_TOPIC);
      topicList.open('work');
      newPages(); // the pill on its other tab
    },
    draw: async () => {
      await longTopics();
      return <TopicSheet desk="work" />;
    },
    act: () => shown(PAGED),
    clip: () => (size() === 'phone' ? $('.row-sheet-content') : sheetRows()),
  },
  // a topic and its branches (the fixture's topic-family): in the pane, the menu and the sheet the branches tied to it by its
  // bar, a pill on the one updated alone (another picked in the pane, whose news would be seen); its own view with their posts
  // too, each run under its topic's name; a branch's with its own alone and the link back
  {
    name: 'topics-pane-family',
    sizes: ['pc'],
    pc: 360,
    height: TALL,
    clip: topicRows,
    before: () => setTopic('work', 'chart-colors'),
    act: () => shown('#topics-pane:has([data-under] [data-topic-new]) [data-pages-pane] a'),
    draw: async () => {
      await onShow('topic-family');
      return <TopicsPane desk="work" covered={false} />;
    },
  },
  {
    name: 'topics-menu-family',
    sizes: ['pc'],
    pc: 420,
    before: () => setTopicsFolded(true),
    act: () => tap('[data-action=topics]', '[data-topics] [data-branches] [data-topic-new]'),
    draw: async () => {
      await onShow('topic-family');
      return <TopicsMenu desk="work" />;
    },
  },
  {
    name: 'topics-sheet-family',
    sizes: ['narrow-phone', 'phone'],
    layout: ['narrow-phone'],
    before: () => {
      topicList.open('work');
      newPages(); // the tabs at their widest, at 320px
    },
    draw: async () => {
      await onShow('topic-family');
      return <TopicSheet desk="work" />;
    },
    act: () => shown(`${PAGED}:has([data-branches] [data-topic-new])`),
    clip: () => (size() === 'phone' ? sheetRows() : $('.row-sheet-content')),
  },
  // a Desk's pages, the pane's part alone (its share the most, so none is cut); then more of them than fit under its topics,
  // the line between dragged down and each list scrolled, fading under its head; a phone's sheet on its other tab
  ...[20, 75].map(
    (share): Shot => ({
      name: share === 20 ? 'pages-pane' : 'pages-pane-dragged',
      sizes: ['pc'],
      pc: 360,
      height: share === 20 ? TALL : 400,
      clip: share === 20 ? () => $('[data-pages-pane]') : undefined,
      layout: share === 20 ? [] : ['pc'],
      before: () => setWidth(PANELS.split, share),
      act: async () => {
        await shown('#topics-pane [data-pages-pane] a');
        if (share === 20) return;
        const lists = [...document.querySelectorAll('#topics-pane header + div')];
        for (const list of lists) list.scrollTop = 45;
        await until(() => lists.length === 2 && lists.every((l) => l.scrollTop === 45), 'both lists scrolled');
      },
      draw: async () => (
        <>
          <TopicsPane desk="personal" covered={false} />
          <div style={{ display: 'none' }}>
            <Chat desk deskName="personal" items={conversationItems(await transcript('topics-interleaved'))} />
          </div>
        </>
      ),
    }),
  ),
  {
    name: 'pages-sheet',
    sizes: ['narrow-phone', 'phone'],
    layout: ['phone'],
    before: () => topicList.open('personal'),
    draw: pagesSheet,
    act: pagesTab,
    clip: () => {
      if (size() === 'phone') return $('.row-sheet-content');
      const list = $('.row-sheet-content [data-page-list]')!;
      list.style.cssText = 'flex: none; height: 400px; overflow: clip'; // whatever the tabs and Cancel leave it
      return list;
    },
  },
  // the list alone: a page's ⋯ open, its older versions in it; two ticked; then what Delete… asks
  ...(
    [
      [
        'pages-menu',
        () => shown('[data-page]').then(() => tap('[data-action="page-more"]', '[data-action="page-delete"]')),
      ],
      ['pages-select', tickTwo],
      [
        'pages-delete',
        () =>
          tickTwo()
            .then(() => tap('[data-action="pages-delete"]', '#cf-ok'))
            .then(blur),
      ],
    ] as const
  ).map(
    ([name, act]): Shot => ({
      name,
      sizes: ['phone', 'pc'],
      pc: 360,
      act,
      draw: () => (
        <div style={{ display: 'flex', flexDirection: 'column', height: 480 }}>
          <Listed />
          <Modals />
        </div>
      ),
      clip: name === 'pages-delete' ? alone('.mantine-Modal-content') : undefined,
    }),
  ),
  familyShot('topic-branches', 'dark-mode', ['narrow-phone', 'phone', 'pc'], '[data-topic-run="chart-legend"]'),
  familyShot('topic-branch', 'chart-colors', ['phone', 'pc'], '[data-topic-bar] ~ nav'),
];
