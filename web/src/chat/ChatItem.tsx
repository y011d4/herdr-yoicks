/** chat/ChatItem.tsx — one item of a chat log (ChatItem): a user turn, the assistant's words, a thinking block, a tool
 *  call or its result, and a compaction's divider. */
import { Box, Button, Code, Divider, Group, Image, Paper, Text, UnstyledButton } from '@mantine/core';
import { Component, Fragment, memo, type ReactNode, type Ref, useCallback, useContext, useState } from 'react';
import { flushSync } from 'react-dom';
import { previewImage } from '../app/Modals.tsx';
import { dueLabel } from '../todos/todos.ts';
import { inlineMarkdown, oneLine } from '../transcript/markdown.ts';
import { COMPACTION, type Cut, FOLDED, isInterrupt, splitNotices, WORKER_NOTICE } from '../transcript/notices.ts';
import { FOLD_OVER, FOLD_SHOW, foldPost, splitThread } from '../transcript/posts.ts';
import { parseQuote, parseRepo, parseTopic, withoutTopic } from '../transcript/quotes.ts';
import type { AskQuestion, TimelineItem, TodoEntry } from '../transcript.ts';
import type { HeadlessCompaction } from '../types.ts';
import { ItemOf, Raw } from './chat-context.ts';
import { Markdown } from './Markdown.tsx';
import { QuoteRef, Repliable } from './Message.tsx';
import { Notice, ThreadHead, WorkerAsks } from './Workers.tsx';

/** When a message was sent (or a to-do item added), in local time (the day too when not `today`'s): "18:00",
 *  "yesterday 09:05", "11/30 09:00". */
export const chatTime = (ts: number, today: number): string => dueLabel(ts, today).text.replace(/^today /, '');

// a Desk message's time (its data-time): dim and small, as CSS content, so the message's text (a test's, Copy's, a
// mouse selection's) stays its words alone. After it, in the same letters, what an interrupt did to the message
// (its data-mark: cutMark). TIME_UNDER: on a line of its own under the bubble.
const TIME =
  'after:text-[10px] after:leading-none after:text-(--color-text-dim) after:content-[attr(data-time)_attr(data-mark)]';
const TIME_UNDER = `${TIME} after:mt-1 after:block`;

// A message an interrupt cut short says so where its time is, as quietly as its time (TIME): "08:53 · interrupted",
// the reply's "· cut off"; the word alone where no time shows (a pane's chat). Its bubble is a shade lighter, no more:
// the chat reads on past it.
const CUT = 'opacity-80';
const cutMark = (word: string, time?: string): string => (time ? ` · ${word}` : word);

// a subagent's turn: dimmed, a dashed rule on its left, its tag on top
const SIDECHAIN = 'chat-sidechain border-l-2 border-(--color-border) pl-2 opacity-85 [--tw-border-style:dashed]'; // the left edge only: no preflight, so border-dashed would dash every side
const SubTag = () => (
  <Text span className="chat-sub-tag" display="inline-block" fz={10} c="dimmed" tt="uppercase" lts="0.04em" mb={3}>
    subagent
  </Text>
);

// a tool call's card: the surface, its left edge in the tool's color (a question's: blocked)
// `call`: its tool_use id (data-call), which a jump to it finds it by, and marks it a moment (data-flash)
const Card = ({
  className,
  edge,
  call,
  children,
}: {
  className: string;
  edge: string;
  call?: string;
  children: ReactNode;
}) => (
  <Paper
    className={`chat-item ${className} border-l-3 ${edge} data-flash:outline-2 data-flash:outline-offset-2 data-flash:outline-(--color-accent)`}
    data-call={call}
    withBorder
    radius={8}
    px={10}
    py={7}
    bg="dark.7"
  >
    {children}
  </Paper>
);
const ToolName = ({ children }: { children: string }) => (
  <Text span className="chat-tool-name" ff="monospace" fz={12} fw={650} c="working">
    {children}
  </Text>
);

/** One item: a user turn (its notices, its bubble, its images; Claude Code's own where a turn was interrupted: a dim
 *  "interrupted", unless the message over it says so; `cut`: what an interrupt did to this item), the assistant's words (on a Desk, a
 *  bubble too), a thinking block, a tool call (a question, a to-do list) or its result. `waiting`: an outbox entry Claude Code
 *  holds yet (Outgoing), its bubble darker. `compaction`: what the compaction this item marks did to the context. `asks`:
 *  its notices (by position: splitNotices' before, then after) a worker's card of what it waits on goes under (WorkerAsks).
 *  A worker's name in it filters the chat to the topic it is in here (ItemOf). */
export const ChatItem = memo(function ChatItem(props: ItemProps) {
  return (
    <ItemOf value={props.item}>
      <Fallback item={props.item}>
        <ItemBody {...props} />
      </Fallback>
    </ItemOf>
  );
});

// An item that fails to draw (a reader of its text throwing) is its text alone, as written, the rest of the chat drawn as
// ever: one message never takes the chat down with it. React still tells the error (the console).
class Fallback extends Component<{ item: TimelineItem; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  render(): ReactNode {
    const { item, children } = this.props;
    return this.state.failed ? (
      <div className="chat-item self-stretch whitespace-pre-wrap wrap-anywhere" data-failed="">
        {'text' in item ? item.text : item.name}
      </div>
    ) : (
      children
    );
  }
}

interface ItemProps {
  item: TimelineItem;
  desk?: boolean;
  today: number;
  cut?: Cut;
  note?: string;
  waiting?: boolean;
  compaction?: HeadlessCompaction;
  asks?: number[];
}

function ItemBody({ item, desk = false, today, cut, note, waiting = false, compaction, asks }: ItemProps) {
  const sub = item.sidechain ? SIDECHAIN : ''; // after a space: Tailwind never finds a class written right before ${…}
  const tag = item.sidechain ? <SubTag /> : null;
  const time = desk && item.ts !== null ? chatTime(item.ts, today) : undefined;
  switch (item.kind) {
    case 'user': {
      // interrupted (or an outbox entry's note: Outgoing): its mark after its time, under its last part (its images, else its words)
      const sent = cut === 'sent';
      const mark = sent ? cutMark('interrupted', time) : note ? cutMark(note, time) : undefined;
      // the images sent with it: under its words, or alone (the bridge sends only data: URLs)
      const images = item.images?.length ? (
        <Group
          className={`chat-item chat-user chat-images max-w-[88%] self-end ${sub} ${time || sent ? `${TIME} after:basis-full after:text-right` : ''}`}
          gap={6}
          justify="flex-end"
          data-time={time}
          data-cut={sent ? cut : undefined}
          data-mark={mark}
        >
          {item.images.map((src, i) => (
            <UnstyledButton
              key={i}
              className={`chat-image-open max-w-full ${sent ? CUT : ''}`}
              aria-label="View image"
              onClick={() => previewImage(src, 'image')}
            >
              <Image
                className="chat-image"
                src={src}
                alt="image"
                mah={160}
                maw="100%"
                w="auto"
                fit="contain"
                radius={10}
              />
            </UnstyledButton>
          ))}
        </Group>
      ) : null;
      if (images && !item.text.trim()) return images;
      const { text } = item;
      // where a compaction cut the conversation, or one failed: a divider across the chat
      const compact = images ? null : COMPACTION.exec(text);
      if (compact) return <Compaction m={compact} figures={compaction} time={time} sub={sub} />;
      // where a turn was interrupted: a dim line, as the bridge's notices are; none under a message that says so itself
      if (isInterrupt(item)) {
        return cut === 'mark' ? null : (
          <Text
            component="div"
            className={`chat-item self-center ${sub} ${time ? `${TIME} after:ml-1.5` : ''}`}
            fz={12}
            c="dimmed"
            ta="center"
            data-interrupted=""
            data-time={time}
          >
            interrupted
          </Text>
        );
      }
      // the user's turn: its time (and its mark) under its images, else under its words
      const [own, ownMark] = images ? [] : [time, mark];
      const bubble = (t: string): ReactNode => {
        const q = parseQuote(t); // a reply: what it quotes on top, then its words
        const tp = parseTopic(q ? q.body : t); // the topic it was sent reading: never shown nor copied, a hint to the Desk alone
        // the repository it is about: a dim line over its words
        const r = parseRepo(tp ? tp.body : q ? q.body : t);
        const words = r ? r.body : tp ? tp.body : q ? q.body : t;
        // its Copy: as sent, its quote and repository lines too, never its topic line
        return (
          <Repliable
            className={`chat-item chat-user max-w-[88%] self-end ${sub} ${own || ownMark ? `${TIME_UNDER} after:text-right` : ''}`}
            of="me"
            text={words}
            copy={withoutTopic(t)}
            time={own}
            cut={ownMark ? cut : undefined}
            mark={ownMark}
          >
            {tag}
            <Paper
              className={`chat-bubble rounded-[14px_14px_4px_14px] ${sent ? CUT : ''}`}
              bg={waiting ? WAITING_BG : 'accent'}
              c="white"
              px={12}
              py={8}
            >
              {q && <QuoteRef q={q} />}
              {r && (
                <Text
                  fz={11}
                  opacity={0.8}
                  mb={2}
                  className="chat-repo wrap-anywhere"
                  data-repo={r.path}
                >{`In ${r.path}`}</Text>
              )}
              {words ? <Folding body={words} own /> : null}
            </Paper>
          </Repliable>
        );
      };
      const { before, body, after } = splitNotices(text);
      if (!before.length && !after.length)
        return (
          <>
            {bubble(text)}
            {images}
          </>
        );
      // the bridge's notices: dim lines, not the user's; under a worker's last, while it waits on the user, what it waits on
      const notices = (ls: string[], from: number): ReactNode =>
        ls.map((l, i) => (
          <Fragment key={i}>
            <Repliable className={`chat-item chat-notice self-center max-w-full ${sub}`} of="notice" text={l}>
              {FOLDED.test(l) ? (
                <Instruction text={l} time={time} />
              ) : (
                <Text
                  component="div"
                  className={`whitespace-pre-wrap wrap-anywhere ${time ? `${TIME} after:ml-1.5` : ''}`}
                  fz={12}
                  c="dimmed"
                  ta="center"
                  data-time={time}
                >
                  <Notice line={l} />
                </Text>
              )}
            </Repliable>
            {asks?.includes(from + i) && <WorkerAsks name={WORKER_NOTICE.exec(l)![2]} />}
          </Fragment>
        ));
      return (
        <>
          {notices(before, 0)}
          {body ? bubble(body) : null}
          {notices(after, before.length)}
          {images}
        </>
      );
    }
    case 'assistant': {
      // the last it said before an interrupt: "cut off" after its time
      const cutOff = cut === 'reply';
      const mark = cutOff ? cutMark('cut off', time) : undefined;
      // a Desk's replies are left bubbles, opposite the user's; a post about its workers without its tag, its heading on top
      if (desk) {
        const { names, summary, body, topic } = splitThread(item.text);
        const head =
          summary || names.length || topic ? <ThreadHead names={names} summary={summary} topic={topic} /> : null;
        return (
          <Repliable
            className={`chat-item chat-assistant max-w-[92%] self-start ${sub} ${time || cutOff ? TIME_UNDER : ''}`}
            of="you"
            text={body.trim() ? body : summary}
            time={time}
            cut={cutOff ? cut : undefined}
            mark={mark}
          >
            {tag}
            <Paper
              className={`rounded-[14px_14px_14px_4px] ${cutOff ? CUT : ''}`}
              withBorder
              bg="dark.7"
              px={12}
              py={8}
            >
              {head}
              {body.trim() && (head ? <Folding body={body} /> : <Markdown text={body} />)}
            </Paper>
          </Repliable>
        );
      }
      // a pane's: its menu has Copy and Show raw text
      return (
        <Repliable
          className={`chat-item chat-assistant self-stretch ${sub} ${cutOff ? TIME_UNDER : ''}`}
          of="you"
          text={item.text}
          cut={cutOff ? cut : undefined}
          mark={mark}
        >
          {tag}
          <Markdown className={cutOff ? CUT : ''} text={item.text} />
        </Repliable>
      );
    }
    case 'thinking':
      return (
        <div className={`chat-item chat-thinking-wrap ${sub}`}>
          <Disclosure className="chat-thinking text-[13px] text-(--color-text-dim)" summary={<i>Thinking</i>}>
            <Box
              className="chat-thinking-body mt-1 whitespace-pre-wrap wrap-anywhere"
              dangerouslySetInnerHTML={{
                // biome-ignore lint/plugin/inner-html: inlineMarkdown's, and a constant span after it
                __html: inlineMarkdown(item.text) + (item.truncated ? '<span class="chat-more">…</span>' : ''),
              }}
            />
          </Disclosure>
        </div>
      );
    case 'tool_use':
      // AskUserQuestion is a question card (read-only here; the answer panel, questions/PromptPanel.tsx, answers it)
      if (item.name === 'AskUserQuestion' && item.ask?.length) {
        return (
          <Card className={`chat-tool chat-ask ${sub}`} edge="border-l-(--color-blocked)" call={item.id}>
            <Group className={time ? `${TIME} after:ml-auto` : undefined} gap={8} align="baseline" data-time={time}>
              <ToolName>Question</ToolName>
            </Group>
            <AskQuestions ask={item.ask} />
          </Card>
        );
      }
      return (
        <Card className={`chat-tool ${sub}`} edge="border-l-(--color-working)">
          <Group className="chat-tool-head" gap={8} align="baseline">
            <ToolName>{item.name}</ToolName>
            {item.summary ? (
              <Text span className="chat-tool-summary break-all" ff="monospace" fz={12} c="dimmed">
                {item.summary}
              </Text>
            ) : null}
          </Group>
          {item.name === 'TodoWrite' && item.todos ? <Todos todos={item.todos} /> : null}
        </Card>
      );
    case 'tool_result':
      return (
        <div className={`chat-item chat-result-wrap ${sub}`}>
          <Disclosure
            className={`chat-result text-[12px] ${item.isError ? 'chat-result-error' : ''}`}
            summary={
              <Text span ff="monospace" inherit c={item.isError ? 'blocked' : 'dimmed'}>
                {item.isError ? 'Error' : 'Result'}
              </Text>
            }
          >
            <Code
              block
              className={`chat-result-body mt-[5px] max-h-[40vh] overflow-auto rounded-md border bg-[#0d0f13] px-2.5 py-2 text-[12px] leading-[1.4] whitespace-pre-wrap wrap-anywhere text-[#bcbcbc] ${item.isError ? 'border-(--color-blocked)' : 'border-(--color-border)'}`}
            >
              {item.text + (item.truncated ? '\n… (truncated)' : '')}
            </Code>
          </Disclosure>
        </div>
      );
  }
}

// the messages opened (Folding), by their words: one drawn again (a reset, the Desk opened again) stays open, for the app's life
const unfolded = new Set<string>();

/** A Desk's post under its head (its tag's summary or workers: a post with no tag never folds), or the user's own message
 *  (`own`: a pasted log): past a few lines (transcript/posts.ts's foldPost) its first lines, then the start of the rest
 *  (decoration: inert), the two cut to FOLD_SHOW lines of its text and one more fading out (in lh, whatever its font size;
 *  half a line more for the space between its blocks); a link of its first lines past them stays in reach (focused, it
 *  scrolls into view; in the user's own it opens the fold). Then Show more · N lines, a pill; Show less once open (a
 *  <details>' summary, a button to a screen reader: the chat's pin hears its toggle, pane-view.ts). The user's own folds by its height as drawn, in lines of its
 *  text: one of a few very long lines too (its N the lines drawn), and never one that only has many as written.
 *  Copy and Reply take the whole message (its Repliable's text), a code block's Copy the whole block; its Show raw text
 *  shows all of it, no fold. */
function Folding({ body, own = false }: { body: string; own?: boolean }) {
  const raw = useContext(Raw);
  const [open, setOpen] = useState(() => unfolded.has(body));
  const [lines, setLines] = useState(0); // the user's own: how many it is tall
  // measured as it is drawn (before the engine scrolls to it), and again as its width changes; not while hidden
  const measured = useCallback((el: HTMLDivElement) => {
    const measure = (): void => {
      if (el.scrollHeight) setLines(el.scrollHeight / parseFloat(getComputedStyle(el).lineHeight));
    };
    measure();
    const seen = new ResizeObserver(() => flushSync(measure));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  let fold = foldPost(body);
  // never cut in two: it is as tall folded as open
  if (own)
    fold = lines < FOLD_OVER + 0.9 ? null : { head: body, hidden: fold?.hidden ?? Math.round(lines) - FOLD_SHOW };
  if (raw || !(own || fold)) return <Markdown text={body} />;
  const cut = !open && fold;
  const toggle = (el: Element): void => {
    const item = el.closest('.chat-item')!;
    unfolded[open ? 'delete' : 'add'](body);
    flushSync(() => setOpen(!open));
    // its top stays in view, however far down it was read
    const log = (item.closest('.chat-log') ?? item).getBoundingClientRect();
    const { top } = item.getBoundingClientRect();
    if (top < log.top || top >= log.bottom) item.scrollIntoView();
    item.dispatchEvent(new Event('toggle')); // the chat's pin hears it before anything else comes
  };
  return (
    <>
      <div
        ref={own ? measured : undefined}
        className={cut ? 'overflow-hidden [mask:linear-gradient(#000_calc(100%-1lh),#0000)]' : undefined}
        style={cut ? { maxHeight: `${FOLD_SHOW + 1.5}lh` } : undefined}
        onScroll={
          own && cut
            ? (e) => {
                toggle(e.currentTarget); // a link in it focused: open, and to it
                document.activeElement?.scrollIntoView({ block: 'nearest' });
              }
            : undefined
        }
      >
        <Markdown text={cut ? cut.head : body} whole={body} />
        {cut && !own && (
          <div className="mt-2" inert>
            <Markdown text={body.slice(cut.head.length)} />
          </div>
        )}
      </div>
      {fold && (
        <details className="mt-1.5" data-fold="" open={open}>
          <Button
            component="summary"
            variant="outline"
            size="compact-sm"
            radius="xl"
            color={own ? '#fff' : undefined}
            className="[&::-webkit-details-marker]:hidden"
            onClick={(e) => {
              e.preventDefault(); // opened by React, with its words
              toggle(e.currentTarget);
            }}
          >
            {open ? 'Show less' : `Show more · ${fold.hidden} lines`}
          </Button>
        </details>
      )}
    </>
  );
}

// a waiting message's bubble: the accent darkened toward the chat's background, its white words clearer than on the accent
const WAITING_BG = 'color-mix(in srgb, var(--color-accent) 50%, var(--color-bg))';

/** A native <details> whose summary has a ▸ (▾ while open) before it, and no marker of the browser's:
 *  the chat's thinking and tool results, the answer panel's terminal. Its state is the element's own (an open one stays
 *  open while the log grows). */
export function Disclosure({
  className,
  summary,
  children,
  ref,
}: {
  className: string;
  summary: ReactNode;
  children: ReactNode;
  ref?: Ref<HTMLDetailsElement>;
}) {
  return (
    <details ref={ref} className={`group ${className}`}>
      <summary className="list-none text-(--color-text-dim) hover:text-(--color-text) before:content-['▸_'] group-open:before:content-['▾_'] [&::-webkit-details-marker]:hidden">
        {summary}
      </summary>
      {children}
    </details>
  );
}

/** Where a compaction cut its conversation (the bridge's line at its transcript's boundary), with what it did to the
 *  context once its Desk's State says it (`figures`: none on a pane's chat, nor for one older than its last 20), or where
 *  a /compact failed and why, in the warnings' orange: a rule across the chat, the words in its middle. */
function Compaction({
  m,
  figures,
  time,
  sub,
}: {
  m: RegExpExecArray;
  figures?: HeadlessCompaction;
  time?: string;
  sub: string;
}) {
  const { auto, failed, why } = m.groups!;
  const context =
    figures?.to == null ? '' : ` · context ${figures.from == null ? '' : `${pct(figures.from)} → `}${pct(figures.to)}`;
  // automatic: Claude Code's own (its line says so), or the bridge's past the Desk's threshold (its figures do)
  const words = failed
    ? `Compaction failed${why ? `: ${why}` : ''}`
    : `Compacted${auto ?? (figures?.auto ? ' automatically' : '')}${context}`;
  return (
    <Divider
      className={`chat-item chat-compaction self-stretch ${sub}`}
      data-compaction={failed ? 'failed' : 'done'}
      color={failed ? 'blocked' : undefined}
      labelPosition="center"
      classNames={{ label: 'whitespace-normal' }}
      label={
        <Text
          span
          fz={12}
          c={failed ? 'blocked' : 'dimmed'}
          ta="center"
          className={`max-w-[85%] wrap-anywhere ${time ? `${TIME} after:ml-1.5` : ''}`}
          data-time={time}
        >
          {words}
        </Text>
      }
    />
  );
}

const pct = (n: number): string => `${Math.round(n)}%`;

/** A schedule's instruction in its wake-up, or a Clear's handover (one notice of all its lines: splitNotices): on one line,
 *  cut to the chat's width, until a tap shows it as written. */
function Instruction({ text, time }: { text: string; time?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Text
      component="div"
      className={`${open ? 'whitespace-pre-wrap wrap-anywhere' : 'flex items-baseline justify-center'} ${time ? `${TIME} after:ml-1.5 after:shrink-0` : ''}`}
      fz={12}
      c="dimmed"
      ta="center"
      data-time={time}
    >
      <UnstyledButton
        className={`hover:text-(--color-text) ${open ? '' : 'min-w-0 truncate'}`}
        fz="inherit"
        aria-expanded={open}
        data-instruction={open ? 'open' : ''}
        onClick={() => setOpen(!open)}
      >
        {open ? text : oneLine(text)}
      </UnstyledButton>
    </Text>
  );
}

// a to-do's mark and its look: done struck through and dim with a green ✓, the one in progress ▸ in blue
const TODO: Record<string, { mark: string; text: string; color: string }> = {
  completed: { mark: '✓', text: 'text-(--color-text-dim) line-through', color: 'text-(--color-done)' },
  in_progress: { mark: '▸', text: 'text-(--color-text)', color: 'text-(--color-working)' },
};

function Todos({ todos }: { todos: TodoEntry[] }) {
  return (
    <ul className="chat-todos mt-1.5 text-[13px]">
      {todos.map((t, i) => {
        const look = TODO[t.status] ?? { mark: '○', text: '', color: '' };
        return (
          <li key={i} className={`todo-${t.status} flex gap-[7px] py-0.5 ${look.text}`}>
            <span className={`todo-mark w-[1em] shrink-0 ${look.color || 'text-(--color-text-dim)'}`}>{look.mark}</span>
            {t.content}
          </li>
        );
      })}
    </ul>
  );
}

function AskQuestions({ ask }: { ask: AskQuestion[] }) {
  return (
    <>
      {ask.map((q, qi) => (
        <div key={qi} className="ask-q mt-1.5">
          {q.header ? (
            <Text span display="inline-block" fz={10} c="dimmed" tt="uppercase" lts="0.04em">
              {q.header}
            </Text>
          ) : null}
          <Text className="ask-q-text wrap-anywhere" fz={14} mt={2} mb={6}>
            {q.question}
          </Text>
          <ul className="ask-opts-static">
            {q.options.map((op, oi) => (
              <li key={oi} className="ask-opt-static flex items-baseline gap-2 py-[3px] text-[13px]">
                <span className="ask-opt-num">{oi + 1}</span>
                <span className="ask-opt-label">{op.label}</span>
                {op.description ? <span className="ask-opt-desc">{op.description}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}
