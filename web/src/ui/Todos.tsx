/**
 * ui/Todos.tsx — what waits on the user at a Desk, and its to-do list. Each Desk's "needs you" count (needsYou): the
 * badge on its square on the rail of Desks (ui/Sidebar.tsx: the PC's sidebar, a phone's drawer), and on a phone the
 * topbar's "Needs you · n" (ui/DeskDrawer.tsx's NeedsOpen, on a running Desk and a stopped one alike), which opens that
 * drawer. The Desk's column (ui/DeskPanel.tsx, beside the rail) lists it (NeedsList): its account's blocked agents, its
 * orchestrator's own question (answered below the chat) and the to-do list, what its orchestrator wrote down (todos.ts);
 * under Other the blocked agents outside any Desk. An item due later waits
 * under Later until its time. A tap on an item opens its menu, in three parts: closing it, Mark done ticks it off
 * (DELETE …/todos/:id, the State push then drops it; a running headless Desk takes up what follows) and Dismiss drops it
 * undone (…?dismiss=1: its orchestrator is told it isn't needed, so no next step follows, and a PR's item isn't taken for
 * a merge); putting it off, Snooze… opens its panel under it (a preset or a day and time: PATCH …/todos/:id {due}; it
 * waits under Later, out of the needs-you count, and comes back with a reminder then; its orchestrator isn't told); and
 * on a running Desk talking about it, Ask the orchestrator puts its quote into the composer (transcript.ts's todoQuote:
 * its text, id, worker and link). A link shows a GitHub PR's repository and number, any other its host (todos.ts's
 * linkLabel); an agent's name opens it (openAgentNamed).
 */
import { Anchor, Badge, Button, CloseButton, Group, Menu, Stack, Text, TextInput, UnstyledButton } from '@mantine/core';
import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { apiDelete, apiPatch } from '../api.ts';
import { deskSummary, orchestratorStatus, type DashboardCard, type DeskSummary } from '../dashboard-group.ts';
import { openAgentNamed } from '../nav.ts';
import { showToast } from '../notify.ts';
import { findPane, store } from '../store.ts';
import { hoursFrom, linkLabel, localInput, nextMorning, snoozeChoices, splitTodos, todoDue, whenLabel } from '../todos.ts';
import type { AppState, OrchestratorView, TodoItem } from '../types.ts';
import { canReviewPR, openReview, ReviewMark, runningReview, stopReview } from './Review.tsx';
import { AgentRow, agentCards, orchestratorLabel, MoreMark, ROW_CLASS, ROW_ITEM, ROW_TARGET, useRowMenu } from './Dashboard.tsx';

/** The time, again at each minute's start: an item due later comes up when its time comes and a usage limit's
 *  countdown ticks (both whole minutes), with no State push. Each wait is measured again, so a phone asleep
 *  catches up as it wakes. */
export function useMinute(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const next = (): void => { t = setTimeout(() => { setNow(Date.now()); next(); }, 60_000 - (Date.now() % 60_000)); };
    next();
    return () => clearTimeout(t);
  }, []);
  return now;
}

/** Whether Desk `o`'s orchestrator itself waits on the user: its question (the status its dot shows). */
const asksUser = (o: OrchestratorView): boolean =>
  orchestratorStatus(o, o.paneId ? findPane(o.paneId)?.pane : undefined, store.seenDone) === 'blocked';

/** The questions Desk `o`'s orchestrator asked and the user put off (or the bridge did): still theirs to answer. */
const putOff = (o: OrchestratorView): number => o.headless?.deferred?.length ?? 0;

/** What waits on the user at Desk `o`: its account's blocked agents, its orchestrator itself when it
 *  waits, the questions put off, its items due now. */
export function needsYou(o: OrchestratorView, state: AppState, now: number): number {
  return deskSummary(agentCards(state, o), store.seenDone).blocked.length + (asksUser(o) ? 1 : 0) + putOff(o) + splitTodos(o.todos ?? [], now).now.length;
}

/** The count on a Desk's square (the rail's, a phone's topbar's); nothing at 0. */
export function NeedsBadge({ n }: { n: number }) {
  return n > 0 ? <Badge className="desk-needs shrink-0" color="blocked" c="white" size="sm" radius="xl" px={6}>{n}</Badge> : null;
}

const head = (text: string): ReactNode => <Text fz={11} fw={700} c="dimmed" tt="uppercase" lts="0.06em">{text}</Text>;

/** What waits on the user at Desk `o` (`s`: its agents' summary): its orchestrator's question, its blocked agents
 *  and its to-do list. A Desk's column's (ui/DeskPanel.tsx: its blocked agents as rows, whose menu asks about one with
 *  `askAgent`). */
export function NeedsList({ o, s, now, ask, askAgent }: { o: OrchestratorView; s: DeskSummary; now: number; ask?: (it: TodoItem) => void; askAgent?: (c: DashboardCard) => void }) {
  return (
    <Stack gap={12}>
      {asksUser(o) && <Text data-asks="" fz={13} c="blocked" fw={600}>{`${orchestratorLabel(o)} is waiting for your answer, below the chat.`}</Text>}
      {/* a stopped Desk has no chat: its questions wait for its Start */}
      {putOff(o) > 0 && (
        <Text data-put-off={putOff(o)} fz={13} c="blocked" fw={600}>
          {`${putOff(o) > 1 ? `${putOff(o)} questions wait` : 'A question waits'} for your answer later, ${o.paneId ? 'below the chat' : 'once it is started'}.`}
        </Text>
      )}
      <Blocked cards={s.blocked} ask={askAgent} askOff={!!o.headless?.pending} />
      {(o.todos?.length ?? 0) > 0 && <Stack gap={4}>{head('To-do')}<Todos o={o} now={now} ask={ask} /></Stack>}
    </Stack>
  );
}

/** Agents waiting on the user, under "Waiting on you", as rows (AgentRow: its menu, with its Ask, `ask`/`askOff`). Nothing
 *  without any. */
export function Blocked({ cards, ask, askOff }: { cards: DashboardCard[]; ask?: (c: DashboardCard) => void; askOff?: boolean }) {
  if (!cards.length) return null;
  return <Stack gap={0} className="-mx-3"><div className="px-3 pb-1">{head('Waiting on you')}</div>{cards.map((c) => <AgentRow key={c.pane.paneId} card={c} ask={ask} askOff={askOff} />)}</Stack>;
}

/** Desk `o`'s items: the ones to do now, then Later (n), closed until tapped. Nothing without items. `ask`:
 *  each menu has Ask the orchestrator, off while its question is open (the composer is the question's then). */
export function Todos({ o, now, ask }: { o: OrchestratorView; now: number; ask?: (it: TodoItem) => void }) {
  const off = !!o.headless?.pending;
  const [open, setOpen] = useState(false);
  const { now: due, later } = splitTodos(o.todos ?? [], now);
  if (!due.length && !later.length) return null;
  return (
    <Stack className="desk-todos" gap={0}>
      {due.map((it) => <Todo key={it.id} desk={o.name} item={it} now={now} ask={ask && (() => ask(it))} off={off} />)}
      {later.length > 0 && (
        <UnstyledButton className="self-start py-1 text-[12px] font-semibold text-(--color-text-dim) hover:text-(--color-text)" data-action="todo-later"
          aria-expanded={open} onClick={() => setOpen(!open)}>
          {`Later (${later.length}) ${open ? '▾' : '›'}`}
        </UnstyledButton>
      )}
      {open && later.map((it) => <Todo key={it.id} desk={o.name} item={it} now={now} ask={ask && (() => ask(it))} off={off} />)}
    </Stack>
  );
}

// the menu's Ask: a speech bubble, drawn as ChatLog.tsx's REPLY_ICON
const ASK_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
  </svg>
);

// the menu's Snooze…: a clock
const SNOOZE_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
  </svg>
);

const REVIEW_ICON = <span className="w-4 text-center" aria-hidden="true">±</span>;

// An item is one target, as an agent row is (Dashboard.tsx's useRowMenu, ROW_TARGET, ROW_CLASS, MoreMark): a tap or a click on
// it (not on its worker or its link, which are theirs), or Enter/Space on it, opens its menu under it: Mark done and Dismiss, then
// Snooze…, then for a GitHub PR where the PC has crit Review diff (ui/Review.tsx; while its review runs, ReviewMark on the
// item and Open review and Stop review), then on a running Desk Ask the orchestrator
// (off while its question is open), a divider between each; the arrow keys move in it, Escape closes it (just
// it: a drawer the item is in, ui/DeskDrawer.tsx, leaves an Escape from inside a menu to the menu). The menu stays in the item's
// DOM, so the drawer of Desks stays open over a Mark done. ⋮ at its right says it has one. Ask's quote focuses the composer: the menu then doesn't put the
// focus back on the item (`leave`). Snooze…'s panel comes right after the item, so Tab goes on into it; it is in the list,
// not a modal, which would fight the drawer's focus trap.
function Todo({ desk, item, now, ask, off }: { desk: string; item: TodoItem; now: number; ask?: () => void; off: boolean }) {
  const [busy, setBusy] = useState(false);
  const [menu, leave] = useRowMenu();
  const [snoozing, setSnoozing] = useState(false);
  const link = item.url ? linkLabel(item.url) : null;
  const review = item.url ? runningReview(store.appState, { desk, url: item.url }) : null;
  const due = item.due != null ? todoDue(item.due, now) : null;
  // done, or dismissed: off the list undone, and its orchestrator told so (no next step follows)
  const remove = async (dismiss: boolean): Promise<void> => {
    setBusy(true); // until the State push drops it
    try {
      await apiDelete(`/api/orchestrators/${encodeURIComponent(desk)}/todos/${encodeURIComponent(item.id)}${dismiss ? '?dismiss=1' : ''}`);
    } catch (err) {
      if ((err as { status?: number }).status === 404) return; // gone already: its orchestrator ticked it off
      setBusy(false);
      showToast(dismiss ? 'Could not dismiss it' : 'Could not tick it off', (err as Error).message);
    }
  };
  const own = (e: SyntheticEvent): void => e.stopPropagation(); // a link's tap is the link's, not the menu's
  return (<>
    <Menu {...menu} disabled={busy}>
      <Menu.Target>
        {/* a line under each but the list's last, so items of two or three lines don't run together */}
        <div {...ROW_TARGET} data-todo={item.id} aria-busy={busy || undefined}
          className={`desk-todo -mx-2 flex items-center gap-2 border-b border-(--color-border) px-2 last:border-b-0 aria-busy:opacity-50 min-h-11 py-1.5 ${ROW_CLASS}`}>
          <div className="min-w-0 flex-1">
            <Text fz={14} className="break-words">{item.text}</Text>
            {(item.agent || link || due) && (
              <Group gap={10} className="text-[12px]">
                {item.agent && <Anchor component="button" fz={12} data-agent={item.agent} onClick={(e) => { own(e); openAgentNamed(item.agent!); }}>{item.agent}</Anchor>}
                {link && <Anchor href={item.url!} target="_blank" rel="noopener noreferrer" fz={12} className="wrap-anywhere" data-link={link} onClick={own}>{`${link} ↗`}</Anchor>}
                {due && <Text span fz={12} fw={due.past ? 600 : undefined} c={due.past ? 'blocked' : 'dimmed'} data-due={due.past ? 'past' : 'later'}>{due.past ? `due ${due.text}` : due.text}</Text>}
                {review && <ReviewMark />}
              </Group>
            )}
          </div>
          <MoreMark busy={busy} />
        </div>
      </Menu.Target>
      <Menu.Dropdown data-todo-menu={item.id}>
        <Menu.Item {...ROW_ITEM} leftSection={<span className="w-4 text-center" aria-hidden="true">&#10003;</span>} data-action="todo-done"
          onClick={() => { void remove(false); }}>Mark done</Menu.Item>
        <Menu.Item {...ROW_ITEM} leftSection={<span className="w-4 text-center" aria-hidden="true">&#10005;</span>} data-action="todo-dismiss"
          onClick={() => { void remove(true); }}>
          Dismiss
          <Text fz={12} c="dimmed">Not needed: no follow-up</Text>
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item {...ROW_ITEM} leftSection={SNOOZE_ICON} data-action="todo-snooze" onClick={() => setSnoozing(true)}>
          Snooze…
          <Text fz={12} c="dimmed">Remind me later</Text>
        </Menu.Item>
        {review ? (<>
          <Menu.Divider />
          <Menu.Item {...ROW_ITEM} leftSection={REVIEW_ICON} data-action="todo-review-open" onClick={() => { void openReview({ desk, url: item.url! }); }}>
            Open review
            <Text fz={12} c="dimmed">The PR in crit, in a tab</Text>
          </Menu.Item>
          <Menu.Item {...ROW_ITEM} leftSection={<span className="w-4" />} data-action="todo-review-stop" onClick={() => { void stopReview(review.id); }}>
            Stop review
            <Text fz={12} c="dimmed">Ends it; nothing is sent</Text>
          </Menu.Item>
        </>) : canReviewPR(store.appState, item.url) && (<>
          <Menu.Divider />
          <Menu.Item {...ROW_ITEM} leftSection={REVIEW_ICON} data-action="todo-review" onClick={() => { void openReview({ desk, url: item.url! }); }}>
            Review diff
            <Text fz={12} c="dimmed">The PR in crit, in a tab</Text>
          </Menu.Item>
        </>)}
        {ask && (<>
          <Menu.Divider />
          <Menu.Item {...ROW_ITEM} leftSection={ASK_ICON} data-action="todo-ask" disabled={off} onClick={() => { leave(); ask(); }}>
            Ask the orchestrator
            {off && <Text fz={12} c="dimmed">Answer its question first</Text>}
          </Menu.Item>
        </>)}
      </Menu.Dropdown>
    </Menu>
    {snoozing && <Snooze desk={desk} item={item} now={now} close={() => setSnoozing(false)} />}
  </>);
}

// Snooze…'s panel, under its item: the presets (snoozeChoices, each with the day and time it comes to, whenLabel: at 01:30
// "tomorrow morning" alone says too little) and a day and time of one's own (tomorrow morning's to start with). A pick
// puts the item off (PATCH …/todos/:id {due}): the State push moves it under Later. The presets follow the minute's clock
// (`now`: useMinute's), so a panel left open goes on saying what each comes to.
function Snooze({ desk, item, now, close }: { desk: string; item: TodoItem; now: number; close: () => void }) {
  const choices = snoozeChoices(now);
  // A preset as it is picked: the time it shows. Where the panel's clock missed a tick (two minutes or more behind: a phone
  // just woken; a tick a moment late is not that), "In 1 hour" is worked out again, an hour from the tap; a named one stays
  // the time it shows.
  const pick = (c: { at: number; hours?: number }): number =>
    c.hours && Date.now() - now >= 2 * 60_000 ? hoursFrom(Date.now(), c.hours) : c.at;
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const snooze = async (due: number): Promise<void> => {
    if (!(due > Date.now())) { setError('Pick a time ahead.'); return; } // NaN too: an input left empty
    setBusy(true);
    setError('');
    try {
      await apiPatch(`/api/orchestrators/${encodeURIComponent(desk)}/todos/${encodeURIComponent(item.id)}`, { due });
      showToast('Snoozed', `Until ${whenLabel(due)}`);
      close();
    } catch (err) {
      if ((err as { status?: number }).status === 404) { close(); return; } // gone already
      setBusy(false);
      setError((err as Error).message);
    }
  };
  return (
    <div data-snooze={item.id} className="-mx-2 border-b border-(--color-border) px-2 pb-2.5">
      <Group justify="space-between" wrap="nowrap">
        <Text fz={12} fw={600} c="dimmed">Snooze until</Text>
        <CloseButton aria-label="Cancel snooze" data-action="snooze-cancel" onClick={close} />
      </Group>
      <Stack gap={6}>
        {/* where a label and its day do not fit on one line (a 320px phone), the day goes under it, whole */}
        {choices.map((c) => (
          <Button key={c.label} variant="default" fullWidth justify="space-between" fw={500} disabled={busy} data-snooze-at={c.at}
            classNames={{ root: 'h-auto min-h-11 py-1.5', inner: 'flex-wrap gap-x-2.5', label: 'overflow-visible', section: 'ms-0' }}
            rightSection={<Text span fz={13} c="dimmed">{whenLabel(c.at)}</Text>} onClick={() => { void snooze(pick(c)); }}>{c.label}</Button>
        ))}
        {/* the date and time need about 14rem: in a PC's narrow Desk column, Snooze goes under them */}
        <Group gap={6} justify="flex-end">
          <TextInput type="datetime-local" className="min-w-56 flex-1" ref={input} aria-label="Snooze until, a day and time" data-snooze-input=""
            defaultValue={localInput(nextMorning(now))} min={localInput(now)} disabled={busy} />
          <Button disabled={busy} data-action="snooze-at" onClick={() => { void snooze(new Date(input.current!.value).getTime()); }}>Snooze</Button>
        </Group>
      </Stack>
      {error && <Text fz={12} c="red" mt={6} data-snooze-error="">{error}</Text>}
    </div>
  );
}
