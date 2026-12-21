/** MOCK, never merged: two ways to tell a Desk's topics apart, drawn over the fixture's `mock-topics` chat (five topics
 *  interleaved). A: a list of topics as the way in, a topic's posts alone after a tap, All as a switch. B: the one stream,
 *  each topic's run of posts under a colour bar and a header where the topic changes. Inline styles only (this dir is
 *  outside Tailwind's sources). */
import { Badge, Button, SegmentedControl, Text, UnstyledButton } from '@mantine/core';
import type { ReactNode } from 'react';
import { paneNamed } from '../app/nav.ts';
import { ChatItem } from '../chat/ChatItem.tsx';
import { StatusDot } from '../shared/Status.tsx';
import { topicColor, TopicMark } from '../topics/Topics.tsx';
import { dueLabel } from '../todos/todos.ts';
import type { TimelineItem } from '../transcript.ts';
import { conversationItems } from '../transcript/conversation.ts';
import { splitThread } from '../transcript/posts.ts';
import { topicItems } from '../transcript/topics.ts';
import { Chat, type Shot, shown, transcript, until } from './kit.tsx';

interface Topic { slug: string; summary: string; workers: string[]; last: number; fresh: number; waits: boolean; items: TimelineItem[] }
interface Data { items: TimelineItem[]; of: Map<TimelineItem, string[]>; topics: Topic[]; none: number }

const status = (name: string): string => paneNamed(name)?.agent?.status ?? 'stopped';
const time = (ts: number): string => dueLabel(ts, Date.now()).text.replace(/^today /, '');
const css = (slug: string): string => `var(--mantine-color-${topicColor(slug).replace('.', '-')})`;

/** The fixture's chat by topic: each topic's items, latest summary, workers, last update, posts since the user's last look
 *  (an hour ago), and whether it waits on the user. ponytail: "waits" = its last post ends in a question or a worker of it
 *  is blocked; a real one would come from the Desk's tag. */
async function load(): Promise<Data> {
  const items = conversationItems(await transcript('mock-topics'));
  const { of, workers } = topicItems(items);
  const looked = Date.now() - 60 * 60_000;
  const by = new Map<string, Topic & { post: string }>();
  for (const it of items) for (const slug of of.get(it)!) {
    const x = by.get(slug) ?? { slug, summary: '', workers: workers.get(slug) ?? [], last: 0, fresh: 0, waits: false, items: [], post: '' };
    x.items.push(it);
    x.last = Math.max(x.last, it.ts ?? 0);
    if (it.kind === 'assistant') {
      const t = splitThread(it.text);
      x.summary = t.summary || x.summary;
      x.post = t.body;
      if ((it.ts ?? 0) > looked) x.fresh++;
    }
    by.set(slug, x);
  }
  const topics = [...by.values()].map((x) => ({ ...x, waits: x.post.trim().endsWith('?') || x.workers.some((w) => status(w) === 'blocked') }))
    .sort((a, b) => b.last - a.last);
  return { items, of, topics, none: items.filter((it) => !of.get(it)!.length).length };
}

const Workers = ({ names }: { names: string[] }) => (
  <span style={{ display: 'inline-flex', gap: 10, fontSize: 12, color: 'var(--color-text-dim)', minWidth: 0 }}>
    {names.map((w) => <span key={w} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' }}><StatusDot status={status(w)} />{w}</span>)}
  </span>
);
const Slug = ({ slug, size = 14.5 }: { slug: string; size?: number }) => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0, fontWeight: 700, fontSize: size }}>
    <TopicMark slug={slug} /><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><span style={{ color: 'var(--color-accent)' }}># </span>{slug}</span>
  </span>
);
const NeedsYou = () => <Badge color="blocked" variant="light" size="sm" radius="sm" style={{ flexShrink: 0 }}>Needs you</Badge>;

/** A's switch over the Desk's chat: its topics (the way in), or every message as now. */
const Switch = ({ value }: { value: 'topics' | 'all' }) => (
  <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)' }}>
    <SegmentedControl fullWidth size="xs" value={value} data={[{ label: 'Topics', value: 'topics' }, { label: 'All messages', value: 'all' }]} />
  </div>
);

/** A: a row of the list, newest update first. */
function Row({ x, on = false }: { x: Topic; on?: boolean }) {
  return (
    <UnstyledButton style={{ display: 'block', width: '100%', padding: '11px 14px', borderBottom: '1px solid var(--color-border)', background: on ? 'var(--color-surface-2)' : undefined }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Slug slug={x.slug} />
        {x.waits && <NeedsYou />}
        <Text span fz={11.5} c="dimmed" ml="auto" style={{ flexShrink: 0 }}>{time(x.last)}</Text>
      </span>
      <Text fz={13} lh={1.45} mt={3} ml={15} c={x.fresh ? undefined : 'dimmed'} lineClamp={2}>{x.summary}</Text>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, marginLeft: 15 }}>
        <Workers names={x.workers} />
        {!!x.fresh && <Badge color="accent" size="sm" radius="xl" ml="auto" style={{ flexShrink: 0 }}>{`${x.fresh} new`}</Badge>}
      </span>
    </UnstyledButton>
  );
}

function List({ d, on }: { d: Data; on?: string }) {
  return (
    <div>
      {d.topics.map((x) => <Row key={x.slug} x={x} on={x.slug === on} />)}
      {!!d.none && <Text fz={12} c="dimmed" px={14} py={12}>{`${d.none} messages in no topic: under All messages only.`}</Text>}
    </div>
  );
}

/** A: one topic's posts alone, its head on top (a phone's with ‹ Topics, the way back). */
function TopicView({ d, slug, back }: { d: Data; slug: string; back: boolean }) {
  const x = d.topics.find((t) => t.slug === slug)!;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
      <div style={{ padding: '8px 12px 10px', borderBottom: '1px solid var(--color-border)', background: 'var(--color-surface)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {back && <Button variant="subtle" color="gray" size="compact-sm" px={4} fz={13}>‹ Topics</Button>}
          <Slug slug={slug} size={15} />
          {x.waits && <NeedsYou />}
        </div>
        <Text fz={12.5} c="dimmed" mt={4} lineClamp={2}>{x.summary}</Text>
        <div style={{ marginTop: 4 }}><Workers names={x.workers} /></div>
      </div>
      <Chat desk items={x.items} />
    </div>
  );
}

/** B: the whole stream, each run of one topic's items under its colour bar, a header where the topic changes. An item of
 *  no topic, or of several (a message both answer), has no bar. */
function Stream({ d }: { d: Data }) {
  const today = new Date().setHours(0, 0, 0, 0);
  const runs: { slug: string | null; items: TimelineItem[] }[] = [];
  for (const it of d.items) {
    const ts = d.of.get(it)!;
    const slug = ts.length === 1 ? ts[0] : null;
    const last = runs.at(-1);
    if (last && last.slug === slug) last.items.push(it);
    else runs.push({ slug, items: [it] });
  }
  return (
    <div className="chat-log" data-chat="">
      {runs.map((r, i) => (r.slug ? (
        <section key={i} style={{ display: 'flex', flexDirection: 'column', gap: 10, borderLeft: `4px solid ${css(r.slug)}`, paddingLeft: 10, marginLeft: -4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, fontWeight: 700, color: css(r.slug) }}>
            <TopicMark slug={r.slug} /><span># {r.slug}</span>
          </div>
          {r.items.map((it, j) => <ChatItem key={j} item={it} desk today={today} />)}
        </section>
      ) : r.items.map((it, j) => <ChatItem key={`${i}.${j}`} item={it} desk today={today} />)))}
    </div>
  );
}

/** A shot of one screen of a long chat (the shots are cut at the window's height, 800px on a PC): the box a screen tall,
 *  the chat scrolled `page` screens down (less 80px, to overlap), or to its end (-1, where a Desk opens). */
const screen = (name: string, page: number, draw: () => Promise<ReactNode>, sizes: Shot['sizes'] = ['phone', 'pc']): Shot => ({
  name, sizes, height: 800, draw,
  act: async () => {
    const log = await shown('#shot .chat-log');
    await until(() => log.querySelector('.chat-item'), 'the chat');
    await new Promise((r) => setTimeout(r, 800)); // ponytail: a fixed wait for the cards a chat draws at its end (a blocked worker's)
    log.scrollTop = page < 0 ? log.scrollHeight : page * (log.clientHeight - 80);
  },
});

export const mockShots: Shot[] = [
  // A on a phone: the list (the Desk opens on it), a topic tapped, and All messages (the chat as now, at its end)
  { name: 'mock-a-list', draw: async () => <><Switch value="topics" /><List d={await load()} /></> },
  { name: 'mock-a-topic', draw: async () => <TopicView d={await load()} slug="sidebar-flake" back /> },
  screen('mock-a-all', -1, async () => { const d = await load(); return <><Switch value="all" /><Chat desk deskName="personal" items={d.items} /></>; }, ['phone']),
  // A on a PC: the list beside the topic picked
  { name: 'mock-a-pc', sizes: ['pc'], pc: 1032, height: 640, draw: async () => {
    const d = await load();
    return (
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <div style={{ width: 340, flexShrink: 0, borderRight: '1px solid var(--color-border)', overflowY: 'auto' }}><Switch value="topics" /><List d={d} on="pr-119-review" /></div>
        <TopicView d={d} slug="pr-119-review" back={false} />
      </div>
    );
  } },
  // B: the stream as now, the topics told apart by bars, headers and runs; screen by screen from its top
  ...[1, 2, 3].map((n) => screen(`mock-b-${n}`, n - 1, async () => <Stream d={await load()} />)),
];
