/**
 * chat/ChatLog.tsx — a chat log's items (Claude Code's transcript, TimelineItems) as React components on
 * Mantine's, drawn by pane-view.ts into its #chat-log. The engine keeps the element, the items' source,
 * and the scroll: this only draws, in a React root of its own on that element (under its own
 * MantineProvider, the app's theme), and synchronously (flushSync), so the engine measures and scrolls
 * the new DOM at once. A reset draws the log afresh (no <details> stays open across it); an append adds
 * to its end and leaves what is on show as it is (an open tool result stays open). Each item is ChatItem.tsx's; the
 * prose is renderMarkdown's HTML, escaped (Markdown.tsx); everything else is React's text. The class names the
 * tests and e2e read (chat-item, chat-user, chat-assistant, chat-result…) stay on their elements.
 */
import { ActionIcon, Button, Divider, Group, MantineProvider, Paper, Text, UnstyledButton } from '@mantine/core';
import { Fragment, type ReactElement, type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { openCompact } from '../app/Modals.tsx';
import { paneNamed } from '../app/nav.ts';
import {
  bridgePosts,
  deskNamed,
  deskTopics,
  olderPosts,
  readDeskTopics,
  setDeskChat,
  setTopic,
  store,
  UNREAD,
  useStore,
} from '../shared/store.ts';
import { topicCss } from '../shared/topic-colors.ts';
import { theme } from '../theme.ts';
import { Slug } from '../topics/Topics.tsx';
import { oneLine } from '../transcript/markdown.ts';
import { cuts, lastBlocked, splitNotices, stoppedReply, WORKER_NOTICE } from '../transcript/notices.ts';
import { splitThread } from '../transcript/posts.ts';
import { isTopicSlug, topicLine, withoutTopic } from '../transcript/quotes.ts';
import { openReplies, topicFamily } from '../transcript/topics.ts';
import type { TimelineItem } from '../transcript.ts';
import type { HeadlessCompaction, HeadlessOutgoing } from '../types.ts';
import { ChatItem } from './ChatItem.tsx';
import { AddTodo, DeskOf, ReplyTo } from './chat-context.ts';
import { copyAndSay } from './Markdown.tsx';
import type { ChatLog, ChatLogOpts } from './pane-view.ts';
import { postKeys } from './read-line.ts';
import { SuggestionBar } from './SuggestionBar.tsx';
import { EndAsks } from './Workers.tsx';

/** A chat log drawn into `el`: pane-view.ts's, which gets it passed in (its `chatLog` option). */
export function createChatLog(
  el: HTMLElement,
  { desk = false, reply, todo, answer, undelivered, interrupt, clear, goBack, deskName }: ChatLogOpts = {},
): ChatLog {
  const root = createRoot(el);
  const self = {};
  let items: TimelineItem[] = [];
  const show = (next: TimelineItem[]): void => {
    items = next;
    if (deskName) setDeskChat(self, { desk: deskName, items });
  };
  let outbox: HeadlessOutgoing[] = [];
  let compacted = new Map<string, HeadlessCompaction>();
  let typing: string | null = null;
  let line: string | null = null;
  // the ids of the user items it has had, across resets (a capped tail may no longer hold an outbox entry's item)
  const had = new Set<string>();
  const note = (list: TimelineItem[]): number => {
    const n = had.size;
    for (const it of list) if (it.kind === 'user' && it.id) had.add(it.id);
    return had.size - n;
  };
  let drawn = 0; // each reset: a fresh tree
  let midnight: ReturnType<typeof setTimeout> | undefined;
  // what became of the messages drawn waiting (Outgoing), said once to a screen reader: read (taken, or its item here),
  // or not sent; one that only left the outbox (given back by an interrupt, dropped at a turn's end) says nothing.
  // A reset (a Clear's new session, a reconnect) empties it, so the log's text is its items alone again.
  let waiting: HeadlessOutgoing[] = [];
  let said = '';
  let told = 0; // each new saying: a new node in the region, so the same words are said again (a second "yes" read)
  const hear = (): void => {
    const now: string[] = [];
    for (const w of waiting) {
      const o = outbox.find((e) => e.id === w.id);
      const what =
        had.has(w.id) || o?.state === 'taken' ? 'Read by the Desk' : o?.state === 'undelivered' ? 'Not sent' : '';
      if (what) now.push(`${what}: ${oneLine(w.text).slice(0, 80)}`);
    }
    if (now.length) {
      said = now.join('. ');
      told++;
    }
    waiting = outbox.filter((o) => o.state === 'queued' && !had.has(o.id));
  };
  // the app's provider already wrote Mantine's variables and global classes: this one only gives the theme
  const draw = (): void => {
    hear(); // a Desk's alone has an outbox
    flushSync(() =>
      root.render(
        <MantineProvider theme={theme} forceColorScheme="dark" withCssVariables={false} withGlobalClasses={false}>
          <ReplyTo value={reply ?? null}>
            <AddTodo value={todo ?? null}>
              <DeskOf value={deskName ?? null}>
                {/* first, so the log's last child stays its items' (an item, a run of them, or Typing); always there, so a change is heard */}
                {desk && (
                  <div className="sr-only" role="status">
                    <span key={told}>{said}</span>
                  </div>
                )}
                <Items
                  key={drawn}
                  log={el}
                  items={items}
                  outbox={outbox}
                  had={had}
                  compacted={compacted}
                  desk={desk}
                  answer={answer}
                  undelivered={undelivered}
                  interrupt={interrupt}
                  clear={clear}
                  goBack={goBack}
                  busy={typing !== null}
                  line={line}
                />
                {desk && <Typing label={typing} interrupt={interrupt} />}
              </DeskOf>
            </AddTodo>
          </ReplyTo>
        </MantineProvider>,
      ),
    );
    // a Desk's times name the day once it isn't today: drawn again at midnight (a phone asleep then: as it wakes)
    if (!desk) return;
    clearTimeout(midnight);
    midnight = setTimeout(draw, new Date().setHours(24, 0, 0, 0) - Date.now());
  };
  return {
    reset(next) {
      show(next);
      note(next);
      drawn++;
      said = '';
      draw();
      if (deskName) readDeskTopics(deskName);
    },
    append(more) {
      show([...items, ...more]);
      note(more);
      draw();
    },
    outbox(entries) {
      outbox = entries;
      draw();
    },
    compactions(list) {
      compacted = new Map(list.map((c) => [c.id, c]));
      draw();
    },
    taken(list) {
      if (note(list) && outbox.length) draw();
    },
    typing(label) {
      if (label !== typing) {
        typing = label;
        draw();
      }
    },
    line(key) {
      if (key !== line) {
        line = key;
        draw();
      }
    },
    // not during a React render (the pane's unmount calls this): after it
    destroy() {
      clearTimeout(midnight);
      setDeskChat(self, null);
      queueMicrotask(() => root.unmount());
    },
  };
}

function Items({
  log,
  items,
  outbox,
  had,
  compacted,
  desk,
  answer,
  undelivered,
  interrupt,
  clear,
  goBack,
  busy,
  line,
}: {
  log: HTMLElement;
  items: TimelineItem[];
  outbox: HeadlessOutgoing[];
  had: Set<string>;
  compacted: Map<string, HeadlessCompaction>;
  desk: boolean;
  answer?: ChatLogOpts['answer'];
  undelivered?: (id: string, resend: boolean) => void;
  interrupt?: (message?: string) => void;
  clear?: () => void;
  goBack?: (id: string) => void;
  busy: boolean;
  line: string | null;
}) {
  const deskName = useContext(DeskOf);
  const reply = useContext(ReplyTo);
  // filtered to a topic (store.topic): its items and its branches', each run under its own topic's name, the rest a line per
  // run (Gap); the whole chat's otherwise
  const picked = useStore(() => store.topic);
  const tp = useStore(deskTopics);
  const topic = picked && deskName && picked.desk === deskName && tp?.items === items ? picked.slug : null;
  const family = topic ? topicFamily(topic, tp!.list) : [];
  // their posts older than the chat's items, the bridge's (store.ts's olderPosts): first, in runs too
  const older = useStore(() => olderPosts(deskName ?? '', topic ?? ''));
  // filtered or not, the log changes under a chat pinned to its end: the pin follows it, as for an image coming in
  // (pane-view.ts); a topic picked or left, the chat goes to its end (pinned there again), and so it does as its older
  // posts first come (read as it was picked: the chat may have had nothing to scroll); read again, the pin follows them
  const mode = topic ?? '';
  // while filtered, framed in the topic's color (style.css's [data-topic-on]), as the bar over it is filled
  const color = mode && topicCss(mode); // may change under it: an older topic gets its own with its first post here
  useLayoutEffect(() => {
    log.toggleAttribute('data-topic-on', !!color);
    log.style.setProperty('--topic', color);
  }, [log, color]);
  const was = useRef(mode);
  const came = useRef(older);
  useLayoutEffect(() => {
    if (was.current !== mode || (came.current === UNREAD && older.length)) {
      log.scrollTop = log.scrollHeight;
      log.dispatchEvent(new Event('moved'));
    } else if (came.current === older) return;
    was.current = mode;
    came.current = older;
    log.dispatchEvent(new Event('load'));
  }, [log, mode, older]);
  // an outbox entry the transcript has (an item with its id; one of several taken in as one turn, which has the last one's:
  // its words, those of one typed after it perhaps right behind) is that item: never drawn twice
  const taken = (o: HeadlessOutgoing): boolean =>
    o.state === 'taken' &&
    items.some((it) => it.kind === 'user' && `${it.text}\n`.startsWith(`${o.text}\n`) && (it.ts ?? 0) >= o.at);
  const sent = outbox.filter((o) => !had.has(o.id) && !taken(o));
  // nothing to show while its orchestrator works (a tail of hidden tool calls, a wake-up's first turn): its bubble alone
  if (!items.length && !sent.length && !older.length) {
    const ends = desk && deskName ? <EndAsks desk={deskName} noticed={[]} /> : null;
    return busy ? (
      ends
    ) : (
      <>
        <Text className="chat-empty" m="auto" fz={13} c="dimmed">
          No messages yet.
        </Text>
        {ends}
      </>
    );
  }
  const today = new Date().setHours(0, 0, 0, 0); // a new day draws the times again (a memo'd item keeps its own)
  const cut = cuts(items); // an interrupt appended later marks items before it: those are drawn again
  const asks = desk ? lastBlocked(items) : null; // where a worker waiting on the user shows what it waits on
  // the panes those notices carry: the Desk's other blocked agents have theirs at the end
  const noticed =
    !asks || !deskName
      ? []
      : [...asks].flatMap(([i, at]) => {
          const it = items[i];
          const { before, after } = splitNotices(it.kind === 'user' ? it.text : '');
          return at.flatMap((j) => paneNamed(WORKER_NOTICE.exec([...before, ...after][j])?.[2] ?? '')?.paneId ?? []);
        });
  // under a post, what it suggests answering it with: sent as its Reply would, with its topic's line (rules.md's
  // `> Reading:`), so neither the user nor the Desk takes it for another post's; once sent, the words alone
  const onWay = sent.flatMap((o) => (o.state === 'undelivered' ? [] : o.text));
  const open = answer && tp?.items === items ? openReplies(items, tp.of, onWay) : null;
  const keys = desk ? postKeys(items) : [];
  const stopped = clear && deskName ? stoppedReply(items) : -1;
  // each drawn by its place in `items` (appended only: a place is an item), with its topic where it has only one (a
  // Desk's chat on show: runs, TopicRun)
  const row = (it: TimelineItem, i: number): Row => {
    const ts = desk && tp?.items === items ? tp.of.get(it)! : [];
    const slug = ts.length === 1 ? ts[0] : null;
    const o = open?.get(it);
    // (always in one: the item stays the same element as they come and go) a Desk's post in a box of no layout, for read-line.ts
    const Post = keys[i] ? 'div' : Fragment;
    return [
      slug,
      <Post key={i} {...(keys[i] && { className: 'contents', 'data-post': keys[i] })}>
        <ChatItem
          item={it}
          desk={desk}
          today={today}
          cut={cut.get(i)}
          asks={asks?.get(i)}
          compaction={it.kind === 'user' && it.id ? compacted.get(it.id) : undefined}
          goBack={goBack}
        />
        {o?.picked && (
          <Text className="flex min-h-9 items-center self-start wrap-anywhere" fz={12} c="dimmed" data-picked="">
            {`✓ ${o.picked}`}
          </Text>
        )}
        {o && !o.picked && it.kind === 'assistant' && (
          <SuggestionBar
            list={it.suggest!}
            send={(s) => {
              const topic = slug && isTopicSlug(slug) ? topicLine(slug, splitThread(it.text).summary) : '';
              return answer!([o.quote, topic, s].filter(Boolean).join('\n\n'));
            }}
            edit={(s) => reply?.(o.quote, s)}
          />
        )}
        {i === stopped && <Stopped desk={deskName!} clear={clear!} />}
      </Post>,
    ];
  };
  let rows: Row[] = items.map(row);
  if (topic) {
    // a run of items in other topics: a line; the user's messages no answer has come to yet stay in view, and
    // a worker's notice with its card of what it waits on
    // (keyed by what each is: a branch coming or going puts posts between them)
    rows = older.map((it) => [
      bridgePosts.get(it)!,
      <ChatItem key={JSON.stringify(it)} item={it} desk={desk} today={today} />,
    ]);
    let out: Row[] = [],
      from = 0;
    const gap = (): void => {
      if (out.length)
        rows.push([
          null,
          <Gap key={`gap${from}`} n={out.length}>
            {runs(out)}
          </Gap>,
        ]);
      out = [];
    };
    items.forEach((it, i) => {
      if (cut.get(i) === 'mark') return; // drawn as the mark of the item over it: nothing to hide or count
      const waits = tp!.pending.includes(it);
      if (!waits && !asks?.get(i)?.length && !tp!.of.get(it)!.some((s) => family.includes(s))) {
        if (!out.length) from = i;
        out.push(row(it, i));
        return;
      }
      gap();
      rows.push(row(it, i));
      if (waits)
        rows.push([
          null,
          <Text key={`wait${i}`} className="self-end" mt={-6} fz={11} c="dimmed" data-topic-pending="">
            Not in a topic until the Desk replies
          </Text>,
        ]);
    });
    if (out.length) rows.push([null, <Newer key="newer" desk={deskName!} slugs={out.map((r) => r[0])} />]);
  }
  // over its post, or over that one's topic's name; between two posts of a topic, inside their run
  const post = line && String(keys.indexOf(line));
  const at = post ? rows.findIndex((r) => r[1].key === post) : -1;
  if (at >= 0) rows.splice(at, 0, [rows[at - 1]?.[0] === rows[at][0] ? rows[at][0] : null, <ReadLine key="read" />]);
  return (
    <>
      {runs(rows)}
      {desk && deskName && <EndAsks desk={deskName} noticed={noticed} />}
      {sent.map((o) => (
        <Outgoing key={o.id} entry={o} today={today} act={undelivered} takeBack={interrupt} />
      ))}
    </>
  );
}

/** Under the last reply when the model's safeguards stopped it (stoppedReply): why the next ones may be stopped too, and the
 *  ways out, each through its own confirmation; Compact between turns only, as in ⋮. */
function Stopped({ desk, clear }: { desk: string; clear: () => void }) {
  const status = useStore(() => deskNamed(desk)?.headless?.status);
  const button = { variant: 'default', radius: 'xl', h: 36, px: 14, fz: 13 } as const;
  return (
    <Paper className="max-w-[92%] self-start rounded-[14px]" data-stopped="" withBorder bg="none" px={12} py={10}>
      <Text fz={13}>
        The model’s safeguards stopped this reply. What they react to may be earlier in the conversation, not in your
        last message.
      </Text>
      <Text fz={13} mt={6}>
        If ordinary messages keep being stopped, try <b>Compact</b>: the conversation goes on from a summary of it. If
        that fails or doesn’t help, <b>Go back to before this…</b>, in the menu of your message that set them off, drops
        it and all after it. <b>Clear</b> starts a new one.
      </Text>
      <Text fz={12} mt={6} c="dimmed">
        After a Clear, this conversation is no longer in the chat, its topics or the Desk’s search, and the orchestrator
        no longer knows it or follows its workers. To-dos, schedules and running agents stay.
      </Text>
      <Group gap={8} mt={10}>
        <Button
          {...button}
          data-action="stopped-compact"
          disabled={status === 'working' || status === 'blocked'}
          onClick={() => openCompact(desk)}
        >
          Compact…
        </Button>
        <Button {...button} data-action="stopped-clear" onClick={clear}>
          Clear…
        </Button>
      </Group>
    </Paper>
  );
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A row of a chat: its topic when an item of only one (else null), and what it draws. */
type Row = [string | null, ReactElement];

/** A chat's rows, each run of one topic's items under that topic's bar (TopicRun), the rest (an item in no topic, or in
 *  several: a chip for each on top, ThreadHead's; a line) as they are. */
function runs(rows: Row[]): ReactNode[] {
  const out: ReactNode[] = [];
  for (let k = 0, e = 1; k < rows.length; k = e, e = k + 1) {
    const slug = rows[k][0];
    while (slug && rows[e]?.[0] === slug) e++;
    out.push(
      slug ? (
        <TopicRun key={`run ${rows[k][1].key}`} slug={slug}>
          {rows.slice(k, e).map((r) => r[1])}
        </TopicRun>
      ) : (
        rows[k][1]
      ),
    );
  }
  return out;
}

/** In a Desk's chat, a run of items of topic `slug` alone: along a bar of its color, its name on top, a tap on which shows
 *  only that topic (again: the whole chat), as its posts' chips did. */
function TopicRun({ slug, children }: { slug: string; children: ReactNode }) {
  const desk = useContext(DeskOf)!;
  const on = useStore(() => store.topic?.desk === desk && store.topic.slug === slug);
  return (
    <div
      className="-ml-1 flex flex-col gap-2.5 self-stretch border-l-4 pl-2.5"
      style={{ borderLeftColor: topicCss(slug) }}
      data-topic-run={slug}
    >
      <UnstyledButton
        className="flex max-w-full self-start text-[13px] underline-offset-2 hover:underline"
        data-topic={slug}
        aria-pressed={on}
        title={on ? 'Show the whole chat' : `Show only #${slug}`}
        onClick={() => setTopic(desk, on ? null : slug)}
      >
        <Slug slug={slug} />
      </UnstyledButton>
      {children}
    </div>
  );
}

/** Where the user read a Desk's chat up to (read-line.ts). It takes no room, so nothing moves as it comes and goes: a rule
 *  in the gap between two items, its words at the right, where a post's time isn't. */
const ReadLine = () => (
  <div className="relative z-[1] -mt-2.5 h-0 self-stretch" data-read-line="">
    <div className="absolute inset-x-0 top-0 flex items-center gap-2 text-[11px] leading-none font-semibold text-(--color-read)">
      <span className="h-0.5 flex-1 rounded bg-current" />
      Read up to here
      <span className="h-0.5 w-6 rounded bg-current" />
    </div>
  </div>
);

/** In a chat filtered to a topic: a run of `n` items of other topics, as a line saying so; a tap shows them (`children`),
 *  dimmed, under it, another hides them again. */
function Gap({ n, children }: { n: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Divider
        className="chat-gap self-stretch"
        variant="dashed"
        labelPosition="center"
        label={
          <UnstyledButton
            fz={11.5}
            c="dimmed"
            className="hover:text-(--color-text)"
            aria-expanded={open}
            data-action="topic-gap"
            onClick={() => setOpen(!open)}
          >
            {open ? 'Hide them again' : `${plural(n, 'message')} in other topics`}
          </UnstyledButton>
        }
      />
      {open && (
        <div className="flex flex-col gap-2.5 self-stretch opacity-40" data-topic-peek="">
          {children}
        </div>
      )}
    </>
  );
}

/** At the end of a chat filtered to a topic: how many items of other topics came after its last (`slugs`: each one's topic,
 *  Row's), and in which when that is one; a tap shows the whole chat, at its end, where they are. */
function Newer({ desk, slugs }: { desk: string; slugs: Row[0][] }) {
  const slug = slugs.every((s) => s === slugs[0]) && slugs[0];
  return (
    <UnstyledButton
      className="flex min-h-9 max-w-full items-center self-center rounded-full border border-(--color-border) bg-(--color-surface-2) px-3.5 whitespace-pre hover:border-(--color-text-dim)"
      fz={13}
      data-action="topic-newer"
      onClick={() => setTopic(desk, null)}
    >
      {`${slugs.length} newer in `}
      {slug ? <Slug slug={slug} /> : 'other topics'}
      {' · '}
      <span className="font-semibold text-(--color-accent)">Show all</span>
    </UnstyledButton>
  );
}

/** A message of a Desk's outbox: sent, and not in its transcript yet. The user's bubble as the transcript's item will draw
 *  it, after the items, its images by their count (their data stays in the bridge). While Claude Code holds it behind
 *  the turn running: a darker bubble, no time yet, a clock with what it waits for and Take back; where its child ended before
 *  taking it in: "Not sent", with Resend, Copy and Dismiss. A screen reader hears the change once, from createChatLog's
 *  live region. */
function Outgoing({
  entry,
  today,
  act,
  takeBack,
}: {
  entry: HeadlessOutgoing;
  today: number;
  act?: (id: string, resend: boolean) => void;
  takeBack?: (id: string) => void;
}) {
  const waiting = entry.state === 'queued';
  const lost = entry.state === 'undelivered';
  const images = entry.images ? plural(entry.images, 'image') : '';
  const item: TimelineItem = {
    kind: 'user',
    text: entry.text.trim() || images,
    id: entry.id,
    sidechain: false,
    ts: waiting ? null : entry.at,
  };
  return (
    <div className="chat-outbox contents" data-outbox={entry.state} data-id={entry.id}>
      <ChatItem
        item={item}
        desk
        today={today}
        note={entry.text.trim() && images ? images : undefined}
        waiting={waiting}
      />
      {waiting && (
        <Group className="self-end text-right" gap={4} wrap="nowrap" mt={-6} fz={11} c="dimmed">
          {CLOCK_ICON}
          <span data-note="">Waiting — the Desk reads it after its current step</span>
          {takeBack && (
            <Button
              className="shrink-0"
              variant="subtle"
              size="compact-sm"
              px={4}
              fz={12}
              data-action="take-back"
              onClick={() => takeBack(entry.id)}
            >
              Take back
            </Button>
          )}
        </Group>
      )}
      {lost && (
        <Group className="chat-outbox-actions self-end" gap={4} justify="flex-end" mt={-4}>
          <Text span fz={12} fw={600} c="blocked" mr={4} data-note="">
            Not sent
          </Text>
          {act && (
            <>
              <Button
                variant="subtle"
                size="compact-sm"
                fz={12}
                data-action="resend"
                onClick={() => act(entry.id, true)}
              >
                Resend
              </Button>
              <Button
                variant="subtle"
                size="compact-sm"
                fz={12}
                color="gray"
                data-action="copy"
                onClick={() => copyAndSay(withoutTopic(entry.text))}
              >
                Copy
              </Button>
              <Button
                variant="subtle"
                size="compact-sm"
                fz={12}
                color="gray"
                data-action="dismiss"
                onClick={() => act(entry.id, false)}
              >
                Dismiss
              </Button>
            </>
          )}
        </Group>
      )}
    </div>
  );
}

// a waiting message's clock, drawn as Todos.tsx's SNOOZE_ICON, at its line's size
const CLOCK_ICON = (
  <svg
    className="shrink-0"
    width="12"
    height="12"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </svg>
);

/** A Desk's orchestrator at work (pane-view.ts: while its State says working), where its reply will come: a left bubble
 *  after the outbox (a message queued waits behind this turn), with what it is doing (`label`: its tool, "thinking…",
 *  "compacting…") and at its end ■ (`interrupt`), the turn's stop: on what it stops, and away from Send, which a message
 *  written meanwhile still takes. Its width is its own, not its label's (cut short with an ellipsis), so ■ stays where
 *  the thumb found it as the label changes: 18rem, short of the chat's ↓ on a 390px phone. A screen reader hears that it
 *  works from the Desk's live region (Pane.tsx), once, not each tool. */
function Typing({ label, interrupt }: { label: string | null; interrupt?: () => void }) {
  return label === null ? null : (
    <Paper
      className="chat-typing w-72 max-w-[92%] self-start rounded-[14px_14px_14px_4px]"
      withBorder
      bg="dark.7"
      px={12}
      py={8}
      data-typing=""
    >
      <Group gap={8} wrap="nowrap">
        <span aria-hidden className="flex shrink-0 gap-1">
          {[0, 1, 2].map((i) => (
            <span key={i} className={DOT} style={{ animationDelay: `${i * 160}ms` }} />
          ))}
        </span>
        <Text span ff="monospace" fz={12} c="dimmed" truncate>
          {label}
        </Text>
        {/* as high as the label's line (18px), so the bubble is as tall with it as without; on a touch screen it takes taps
            on 44px around it, past what is drawn (its ::after, out of the box Mantine clips), inside the chat's 10px gaps.
            Its square is drawn, not a glyph (a font's ■ sits on its baseline, off the circle's middle): 8px in the 16px
            inside the border, so on whole pixels */}
        {interrupt && (
          <ActionIcon
            id="btn-desk-interrupt"
            className="ml-auto shrink-0 touch:overflow-visible touch:after:absolute touch:after:-inset-[14px]"
            variant="default"
            size="xs"
            radius="xl"
            c="blocked"
            aria-label="Interrupt"
            title="Interrupt: stop this turn (the message just sent comes back to the composer)"
            onClick={() => interrupt()}
          >
            <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
              <rect width="8" height="8" rx="1" fill="currentColor" />
            </svg>
          </ActionIcon>
        )}
      </Group>
    </Paper>
  );
}
const DOT = 'size-1.5 rounded-full bg-(--color-text-dim) motion-safe:animate-typing';
