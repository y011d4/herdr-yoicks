/** chat/Workers.tsx — the workers a Desk's chat names: a notice's name (Notice), a post's heading of its topics and
 *  workers (ThreadHead), and the cards of what a blocked one waits on (WorkerAsks, EndAsks). */
import { Anchor, UnstyledButton } from '@mantine/core';
import { useContext, useSyncExternalStore } from 'react';
import { openWorker, paneNamed } from '../app/nav.ts';
import { QuestionCard } from '../questions/QuestionCard.tsx';
import { atChatEnd } from '../questions/questions.ts';
import { StatusDot } from '../shared/Status.tsx';
import { bridgePosts, deskTopics, findPane, setTopic, store, subscribe } from '../shared/store.ts';
import { TopicMark } from '../topics/Topics.tsx';
import { inlineMarkdown } from '../transcript/markdown.ts';
import { WORKER_NOTICE } from '../transcript/notices.ts';
import { DeskOf, ItemOf } from './chat-context.ts';

/** A topic of Desk `desk`'s chat, its color (TopicMark) and `# slug`: a tap filters the chat to it (store.ts's setTopic),
 *  or, filtered to it already, shows the whole chat again. */
function TopicChip({ desk, slug }: { desk: string; slug: string }) {
  const on = useSyncExternalStore(subscribe, () => store.topic?.desk === desk && store.topic.slug === slug);
  return (
    <UnstyledButton
      className={`inline-flex h-5 max-w-full shrink-0 items-center gap-1 rounded-md border px-1.5 text-[12px] leading-none font-semibold whitespace-nowrap ${
        on
          ? 'border-(--color-accent)/60 bg-(--color-accent)/18'
          : 'border-(--color-border) bg-(--color-surface-2) hover:border-(--color-accent)/60'
      }`}
      data-topic={slug}
      aria-pressed={on}
      title={on ? 'Show the whole chat' : `Show only #${slug}`}
      onClick={() => setTopic(desk, on ? null : slug)}
    >
      <TopicMark slug={slug} />
      <span className="font-bold text-(--color-accent)" aria-hidden="true">
        #
      </span>
      <span className="min-w-0 truncate">{slug}</span>
    </UnstyledButton>
  );
}

/** Worker `name` as an item of a Desk's chat names it: its status now, and what a click on its name does (nav.ts's
 *  openWorker: the chat filtered to the topic of it the item is in, else its latest; filtered to it already, the agent). */
function useWorker(name: string): { status: string; open: () => void } {
  const desk = useContext(DeskOf);
  const item = useContext(ItemOf);
  const status = useSyncExternalStore(subscribe, () => paneNamed(name)?.agent?.status ?? 'stopped');
  const open = (): void => {
    const t = deskTopics();
    // an older post the bridge read is in its own topic, the one on show
    const own = item && bridgePosts.has(item) ? store.topic?.slug : undefined;
    openWorker(
      name,
      desk,
      (t?.desk === desk && item && (t.of.get(item)?.find((s) => t.workers.get(s)?.includes(name)) ?? own)) || null,
    );
  };
  return { status, open };
}

/** A notice line: a worker's name in it is a link-like button (useWorker: in a Desk's chat, its topic there). */
export function Notice({ line }: { line: string }) {
  const m = WORKER_NOTICE.exec(line);
  return m ? (
    <>
      {m[1]}
      <NoticeName name={m[2]} />
      {m[3]}
    </>
  ) : (
    <>{line}</>
  );
}

function NoticeName({ name }: { name: string }) {
  const { open } = useWorker(name);
  return (
    <Anchor
      component="button"
      type="button"
      className="chat-notice-agent py-1 underline-offset-2 hover:text-(--color-text)"
      underline="always"
      inherit
      data-agent={name}
      onClick={open}
    >
      {name}
    </Anchor>
  );
}

/** On top of a Desk's post about its workers (its thread or topic tag: transcript/posts.ts's splitThread): in a Desk's chat its
 *  topics first where it is in several (TopicChip: a tap filters the chat to one; in one, its run's head names it), then
 *  each worker's status dot and name (a button that opens it, as a notice's), then the summary, the post's headline: on a
 *  line of its own, bold, in the text's color, all of it on as many lines as it takes, never cut (the chat reads by them).
 *  Elsewhere (a pane's chat) a post about one worker without a summary (a small follow-up) has none: it reads as any. */
export function ThreadHead({ names, summary, topic }: { names: string[]; summary: string; topic?: string }) {
  const desk = useContext(DeskOf);
  const item = useContext(ItemOf);
  // its topics in the Desk's chat on show (a worker's is known there) where it is in several (one: its run's head names it,
  // ChatLog.tsx's TopicRun, as it does an older post the bridge read), else its tag's
  const slugs = useSyncExternalStore(subscribe, () => {
    const ts = deskTopics()?.of.get(item!) ?? (bridgePosts.has(item!) ? [] : undefined);
    return desk && (names.length || topic) ? (ts ? (ts.length > 1 ? ts : []) : topic ? [topic] : names).join(' ') : '';
  });
  if (!summary && !slugs && names.length < (desk ? 1 : 2)) return null;
  return (
    <div
      className="chat-thread mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]"
      data-thread={names.join(' ')}
    >
      {slugs !== '' && slugs.split(' ').map((s) => <TopicChip key={s} desk={desk!} slug={s} />)}
      {names.map((n) => (
        <WorkerName key={n} name={n} />
      ))}
      {summary && (
        <span
          className="basis-full text-[16px] font-bold text-(--color-text) wrap-anywhere"
          dangerouslySetInnerHTML={{ __html: inlineMarkdown(summary) }}
        />
      )}
    </div>
  );
}

/** A worker's name with its status now (none in the State: ended, a ring), opening it (useWorker); one wider than the
 *  heading wraps. */
function WorkerName({ name }: { name: string }) {
  const { status, open } = useWorker(name);
  return (
    <UnstyledButton
      className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-left font-semibold underline-offset-2 hover:underline"
      fz="inherit"
      data-agent={name}
      onClick={open}
    >
      <StatusDot status={status} />
      <span className="min-w-0 wrap-anywhere">{name}</span>
    </UnstyledButton>
  );
}

/** Under the chat's last status notice of worker `name`, which says it turned blocked (transcript/notices.ts's lastBlocked), while
 *  the State has it blocked still: what it waits on, as a card answered there (QuestionCard.tsx). Nothing read, or the
 *  worker moved on: nothing, the notice alone. */
export function WorkerAsks({ name }: { name: string }) {
  const paneId = useSyncExternalStore(subscribe, () => {
    const p = paneNamed(name);
    return p?.agent?.status === 'blocked' ? p.paneId : '';
  });
  return paneId ? <QuestionCard paneId={paneId} name={name} at="notice" /> : null;
}

/** At the end of Desk `desk`'s chat, after its items: the cards of its account's blocked agents no notice in it carries (one
 *  started by hand, one whose watch ended, one whose notice waits behind the Desk's question, every one after a Clear or in a fresh session), and of those whose
 *  card was drawn here (a notice coming in later leaves it: questions.ts's atChatEnd). `noticed`: the panes the notices carry. */
export function EndAsks({ desk, noticed }: { desk: string; noticed: string[] }) {
  const ids = useSyncExternalStore(subscribe, () =>
    (store.appState?.orchestrators.find((o) => o.name === desk)?.agents ?? [])
      .filter((id) => findPane(id)?.pane?.agent?.status === 'blocked' && (!noticed.includes(id) || atChatEnd(id)))
      .join(' '),
  );
  return ids
    ? ids.split(' ').map((id) => {
        const p = findPane(id);
        return <QuestionCard key={id} paneId={id} name={p?.pane.agent?.herdrName || p?.tab.label || id} at="end" />;
      })
    : null;
}
