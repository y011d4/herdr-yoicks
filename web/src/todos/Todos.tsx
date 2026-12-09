/**
 * todos/Todos.tsx — what waits on the user at a Desk, and its to-do list. Each Desk's "needs you" count (needsYou): the
 * badge on its square on the rail of Desks (desk/Sidebar.tsx: the PC's sidebar, a phone's drawer), and on a phone the
 * topbar's "Needs you · n" (desk/DeskDrawer.tsx's NeedsOpen, on a running Desk and a stopped one alike), which opens that
 * drawer. The Desk's column (desk/DeskPanel.tsx, beside the rail) lists it (NeedsList): its account's blocked agents, its
 * orchestrator's own question (answered below the chat) and the to-do list, what its orchestrator wrote down (todos.ts);
 * under Other the blocked agents outside any Desk. An item due later waits
 * under Later until its time. At rest an item has no button but its ○ (a touch screen's). With a mouse (app.css's `mouse`:
 * a pointer that hovers, whatever the width) an item hovered or focused shows ✓ (Mark done) and ⋯ (its menu), an agent row's buttons (RowIcons), on its first line's
 * right end; on a touch screen ○ at its left, Mark done at a tap, does instead, and a swipe right ticks it off, a swipe left
 * uncovers Snooze, Dismiss and More, a long press opens its sheet of actions (swipe.ts reads the finger). A tap on an item
 * opens its menu, in three parts: closing it, Mark done ticks it off (DELETE
 * …/todos/:id, the State push then drops it; a running headless Desk takes up what follows) and Dismiss drops it undone
 * (…?dismiss=1: its orchestrator is told it isn't needed, so no next step follows, and a PR's item isn't taken for a
 * merge); putting it off, Snooze… opens its choices right under it, the menu staying open (a preset or a day and time of
 * one's own; a swipe's Snooze, under the item: PATCH …/todos/:id {due}; it waits
 * under Later, out of the needs-you count, and comes back with a reminder then; its orchestrator isn't told); and on a
 * running Desk talking about it, Ask the orchestrator puts its quote into the composer (transcript.ts's todoQuote: its
 * text, id, worker and link), and Show in chat, where the Desk's chat on show has the post it came from,
 * takes the chat there (ChatLog.tsx's showTodoSource). Its note, why it is there, is a dim line under its text, two lines
 * at most (all of it on hover and in its sheet). Done, Dismiss and Snooze turn the item into a line saying so with Undo for todos.ts's
 * UNDO_WINDOW (5 s), and only then is the request sent: an Undo sends nothing (`act`). Meanwhile it is out of every count
 * (openTodos), back in at an Undo or a failure. A link shows a GitHub PR's
 * repository and number, any other its host (todos.ts's linkLabel); an agent's name filters the Desk's chat on show to its topic
 * (nav.ts's openWorker; filtered to it already, or none: the agent itself).
 */
import { Anchor, Badge, Button, CloseButton, Group, Loader, Menu, Stack, Text, TextInput, UnstyledButton } from '@mantine/core';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from 'react';
import { apiDelete, apiPatch } from '../shared/api.ts';
import { deskSummary, orchestratorStatus, type DashboardCard, type DeskSummary } from '../shared/dashboard-group.ts';
import { openWorker } from '../app/nav.ts';
import { showToast } from '../shared/notify.ts';
import { awaiting, deskChatItems, dismissAwaiting, findPane, store, subscribe as subscribeState } from '../shared/store.ts';
import { actionLabel, dayAt, hoursFrom, linkLabel, localInput, nextMorning, snoozeChoices, splitTodos, todoDue, todoRequest, UNDO_WINDOW, whenLabel, type TodoAction } from './todos.ts';
import { todoSource, type Awaiting } from '../transcript.ts';
import type { AppState, OrchestratorView, TodoItem } from '../types.ts';
import { showTodoSource } from '../chat/ChatLog.tsx';
import { canReviewPR, openReview, ReviewMark, runningReview, stopReview } from '../review/Review.tsx';
import { AgentRow, agentCards, orchestratorLabel } from '../desk/AgentRow.tsx';
import { focusLost, panelMark, RowSheet, useRowSheet, useRowTouch, type RowAction } from '../shared/RowTouch.tsx';
import { BUBBLE, CHECK, DOTS, icon, ROW_CLASS, ROW_ITEM, ROW_TARGET, RowIcon, RowIcons, RowMenuItems, useRowMenu } from '../shared/rows.tsx';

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
 *  waits, the questions put off, its posts waiting on a reply (store.ts's awaiting: a component counting them calls
 *  useAwaiting), its items due now but those acted on (openTodos). */
export function needsYou(o: OrchestratorView, state: AppState, now: number): number {
  return deskSummary(agentCards(state, o), store.seenDone).blocked.length + (asksUser(o) ? 1 : 0) + putOff(o) + awaiting(o.name).length
    + splitTodos(openTodos(o), now).now.length;
}

/** Desk `desk`'s posts waiting on the user's reply (store.ts's awaiting), drawn again as they change. */
export const useAwaiting = (desk: string): Awaiting[] => useSyncExternalStore(subscribeState, () => awaiting(desk));

/** The count on a Desk's square (the rail's, a phone's topbar's); nothing at 0. */
export function NeedsBadge({ n }: { n: number }) {
  return n > 0 ? <Badge className="desk-needs shrink-0" color="blocked" c="white" size="sm" radius="xl" px={6}>{n}</Badge> : null;
}

const head = (text: string): ReactNode => <Text fz={11} fw={700} c="dimmed" tt="uppercase" lts="0.06em">{text}</Text>;

/** What waits on the user at Desk `o` (`s`: its agents' summary): its orchestrator's question, its posts waiting on a
 *  reply, its blocked agents and its to-do list. A Desk's column's (desk/DeskPanel.tsx: its blocked agents as rows, whose
 *  menu asks about one with `askAgent`). A post waiting: a tap takes the chat to it (as a to-do item's Show in chat), its
 *  × drops it on this device. */
export function NeedsList({ o, s, now, ask, askAgent, close }:
  { o: OrchestratorView; s: DeskSummary; now: number; ask?: (it: TodoItem) => void; askAgent?: (c: DashboardCard) => void; close?: (focus?: boolean) => void }) {
  const waits = useAwaiting(o.name);
  return (
    <Stack gap={12}>
      {asksUser(o) && <Text data-asks="" fz={13} c="blocked" fw={600}>{`${orchestratorLabel(o)} is waiting for your answer, below the chat.`}</Text>}
      {/* a stopped Desk has no chat: its questions wait for its Start */}
      {putOff(o) > 0 && (
        <Text data-put-off={putOff(o)} fz={13} c="blocked" fw={600}>
          {`${putOff(o) > 1 ? `${putOff(o)} questions wait` : 'A question waits'} for your answer later, ${o.paneId ? 'below the chat' : 'once it is started'}.`}
        </Text>
      )}
      {waits.map((w) => {
        const said = `${orchestratorLabel(o)} is waiting for your reply: ${w.text}`;
        return (
          <Group key={`${w.post.ts}${w.line}`} gap={4} wrap="nowrap" align="flex-start" data-awaiting="">
            <UnstyledButton className="min-w-0 flex-1 text-left hover:underline" title={said} data-action="awaiting-show"
              onClick={() => showTodoSource(o.name, { lines: [w.line], post: w.post }, close)}>
              <Text span fz={13} c="blocked" fw={600} lineClamp={2} className="wrap-anywhere">{said}</Text>
            </UnstyledButton>
            <CloseButton size="sm" aria-label={`Dismiss: ${w.text}`} data-action="awaiting-dismiss" onClick={() => dismissAwaiting(o.name, w)} />
          </Group>
        );
      })}
      <Blocked cards={s.blocked} ask={askAgent} askOff={!!o.headless?.pending} close={close} />
      {(o.todos?.length ?? 0) > 0 && <Stack gap={4}>{head('To-do')}<Todos o={o} now={now} ask={ask} close={close} /></Stack>}
    </Stack>
  );
}

/** Agents waiting on the user, under "Waiting on you", as rows (AgentRow: its menu, with its Ask, `ask`/`askOff`;
 *  its Answer…, after `close`, the drawer of Desks it is in). Nothing without any. */
function Blocked({ cards, ask, askOff, close }:
  { cards: DashboardCard[]; ask?: (c: DashboardCard) => void; askOff?: boolean; close?: (focus?: boolean) => void }) {
  if (!cards.length) return null;
  return <Stack gap={0} className="-mx-3"><div className="px-3 pb-1">{head('Waiting on you')}</div>{cards.map((c) => <AgentRow key={c.pane.paneId} card={c} ask={ask} askOff={askOff} close={close} />)}</Stack>;
}

/** Desk `o`'s items: the ones to do now, then Later (n), closed until tapped. Nothing without items. `ask`:
 *  each menu has Ask the orchestrator, off while its question is open (the composer is the question's then). */
export function Todos({ o, now, ask, close }: { o: OrchestratorView; now: number; ask?: (it: TodoItem) => void; close?: (focus?: boolean) => void }) {
  const off = !!o.headless?.pending;
  const [open, setOpen] = useState(false);
  useActed(); // Later's count
  const { now: due, later } = splitTodos(o.todos ?? [], now);
  if (!due.length && !later.length) return null;
  return (
    <Stack className="desk-todos" gap={0}>
      {due.map((it) => <Todo key={it.id} desk={o.name} item={it} now={now} ask={ask && (() => ask(it))} off={off} close={close} />)}
      {later.length > 0 && (
        <UnstyledButton className="self-start py-1 text-[12px] font-semibold text-(--color-text-dim) hover:text-(--color-text)" data-action="todo-later"
          aria-expanded={open} onClick={() => setOpen(!open)}>
          {`Later (${splitTodos(openTodos(o), now).later.length}) ${open ? '▾' : '›'}`}
        </UnstyledButton>
      )}
      {open && later.map((it) => <Todo key={it.id} desk={o.name} item={it} now={now} ask={ask && (() => ask(it))} off={off} close={close} />)}
    </Stack>
  );
}

// What the user did to an item (Done, Dismiss, Snooze), by `<desk>/<id>`, until it is over: on its row with Undo for
// UNDO_WINDOW, then its request on its way (`sent`). Here, not in its row: one acted on in a drawer that then closes, or
// under a Desk no longer on show, still goes. An Undo (`setPending(key)`) clears its timer: nothing is sent.
interface Pending { action: TodoAction; sent: boolean; from: number | null; timer?: ReturnType<typeof setTimeout> }
const pending = new Map<string, Pending>();
let acted = 0; // changes so far: what useActed re-renders on
const listeners = new Set<() => void>();
function setPending(key: string, p?: Pending): void {
  if (p) pending.set(key, p);
  else { clearTimeout(pending.get(key)?.timer); pending.delete(key); }
  acted++;
  for (const l of listeners) l();
}
const subscribe = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const usePending = (key: string): Pending | undefined => useSyncExternalStore(subscribe, () => pending.get(key));
// A request is over once the State shows it, not at its answer, which may come first (the push does, unless the link is
// down) and would count the item again until the push; nor as its row goes (a drawer closed, another Desk on show, Later
// folded), which would too, and let it be acted on twice. A row drawn ends it as it draws the State showing it (`settle`
// with its item: a list held under a finger keeps its line until the finger lifts); with none drawn, the State does.
const drawn = new Map<string, number>(); // the rows drawn of each item
const stateItem = (key: string): TodoItem | undefined => {
  const at = key.lastIndexOf('/');
  return store.appState?.orchestrators.find((o) => o.name === key.slice(0, at))?.todos?.find((t) => t.id === key.slice(at + 1));
};
/** Ends `key`'s sent request once `it`, the item as the State has it (or a row draws it), shows it: gone; a snooze's at its
 *  due, or put off from the due it was sent from (another due set since: it is the State's again). */
function settle(key: string, it: TodoItem | undefined): void {
  const p = pending.get(key);
  if (p?.sent && (!it || (p.action.kind === 'snooze' && (it.due === p.action.due || it.due !== p.from)))) setPending(key);
}
const settleUndrawn = (key: string): void => { if (!drawn.has(key)) settle(key, stateItem(key)); };
subscribeState(() => { for (const key of [...pending.keys()]) settleUndrawn(key); });
/** Re-renders at each item acted on, undone, failed or over: a component that counts items (needsYou, openTodos) calls it,
 *  so its count drops at the tap and comes back at an Undo or a failure. */
export const useActed = (): number => useSyncExternalStore(subscribe, () => acted);
/** Desk `o`'s items but those acted on (done, dismissed or snoozed: Undo still shows, or its request is on its way): what
 *  every count of them counts. Their rows stay in the list, each its line with Undo. */
export const openTodos = (o: OrchestratorView): TodoItem[] => (o.todos ?? []).filter((it) => !pending.has(`${o.name}/${it.id}`));

const FAILED = { done: 'Could not tick it off', dismiss: 'Could not dismiss it', snooze: 'Could not snooze it' };

/** `action` on item `id` of Desk `desk`: its row says so with Undo, and its request goes once UNDO_WINDOW is over. Its
 *  row stays (sent) until the State shows it done (`settle` above): the item dropped, or under Later at its new
 *  due; a failure puts it back and says so; a 404 is one gone already (its orchestrator ticked it off). `from`: the due
 *  it was acted on at, as the user saw it. */
function act(desk: string, id: string, action: TodoAction, from: number | null): void {
  const key = `${desk}/${id}`;
  setPending(key, { action, from, sent: false, timer: setTimeout(() => { void send(); }, UNDO_WINDOW) });
  async function send(): Promise<void> {
    const mine: Pending = { action, from, sent: true };
    setPending(key, mine);
    settleUndrawn(key); // a snooze to the due it has: no push will say so
    const r = todoRequest(desk, id, action);
    try {
      await (r.body ? apiPatch(r.path, r.body) : apiDelete(r.path));
      settleUndrawn(key); // the push came first
    } catch (err) {
      if ((err as { status?: number }).status === 404) { settleUndrawn(key); return; }
      if (pending.get(key) === mine) setPending(key); // not one acted on since (its own due's snooze was over at once)
      showToast(FAILED[action.kind], (err as Error).message);
    }
  }
}


// the menu's Snooze…: a clock
const SNOOZE_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
  </svg>
);

const REVIEW_ICON = <span className="w-4 text-center" aria-hidden="true">±</span>;
// the menu's Show in chat: a message with its lines
const SHOW = <><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /><path d="M7 8h10M7 12h6" /></>;

// An item is one target, as an agent row is (rows.tsx's useRowMenu, ROW_TARGET, ROW_CLASS): a tap or a click on it (not
// on ○, its worker, its link or its buttons, which are theirs), or Enter/Space on it, opens its menu under it: Mark done and
// Dismiss, then Snooze…, then for a GitHub PR where the PC has crit Review diff (review/Review.tsx; while its review runs,
// ReviewMark on the item and Open review and Stop review), then on a running Desk Ask the orchestrator (off while its
// question is open), a divider between each; the arrow keys move in it, Escape closes it (just it: a drawer the item is in,
// desk/DeskDrawer.tsx, leaves an Escape from inside a menu to the menu). The menu stays in the item's DOM, so the drawer of
// Desks stays open over a Mark done. At rest an item shows what it is and no button (no ⋮). Ask's quote focuses the
// composer: the menu then doesn't put the focus back on the item (`leave`). Snooze… opens its choices (SnoozeChoices) right
// under it, in the menu, which stays open (RowAction's `panel`), as its sheet does; a swipe's Snooze, under the item
// (Snooze), in the list, not a modal.
// With a mouse (app.css's `mouse`: a pointer that hovers, whatever the width), the item hovered, focused from the keyboard
// (then Tab goes on to them) or with its menu open shows ✓ (Mark done) and ⋯ (its menu), as an agent row does (RowIcons), over its right end, on its first line, the
// row's height as it was; on a touch screen, which has no hover, ○ at its left ticks it off instead, and a finger swipes it
// or presses it long (RowTouch.tsx's useRowTouch): its sheet (RowSheet) has its menu's actions. Done, Dismiss and Snooze turn it into a line
// that says so with Undo (`act`): the focus, gone with what was pressed, goes onto Undo, and from there back onto the item.
function Todo({ desk, item, now, ask, off, close }: { desk: string; item: TodoItem; now: number; ask?: () => void; off: boolean; close?: (focus?: boolean) => void }) {
  const key = `${desk}/${item.id}`;
  const p = usePending(key);
  const [menu, leave] = useRowMenu();
  const [snoozing, setSnoozing] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  const was = useRef(!!p);
  useEffect(() => {
    if (was.current !== !!p && focusLost()) (p ? undo : row).current?.focus();
    was.current = !!p;
  }, [p]);
  // its request ended as it draws the State showing it (settle); once it goes, by the State
  useEffect(() => { settle(key, item); });
  useEffect(() => {
    drawn.set(key, (drawn.get(key) ?? 0) + 1);
    return () => {
      const n = drawn.get(key)! - 1;
      if (n) drawn.set(key, n);
      else { drawn.delete(key); settle(key, stateItem(key)); }
    };
  }, [key]);
  const link = item.url ? linkLabel(item.url) : null;
  const review = item.url ? runningReview(store.appState, { desk, url: item.url }) : null;
  const due = item.due != null ? todoDue(item.due, now) : null;
  // the post it came from, where the Desk's chat on show has it (transcript.ts's todoSource): its Show in chat
  const chat = useSyncExternalStore(subscribeState, () => (item.source ? deskChatItems(desk) : null));
  const from = useMemo(() => (chat && item.source ? todoSource(chat, item.source) : null), [chat, item.source]);
  const sheet = useRowSheet(row);
  // its sheet too, where Snooze…'s choices were picked (an action of the sheet's own closes it): back with Undo, it stays shut
  const take = (a: TodoAction): void => { setSnoozing(false); sheet.close(false); act(desk, item.id, a, item.due); };
  const sw = useRowTouch({ press: sheet.show, swipe: { face: row, done: () => take({ kind: 'done' }) } });
  const own = (e: SyntheticEvent): void => e.stopPropagation(); // a link's tap is the link's, not the menu's
  if (p) {
    return (
      <div data-todo-undo={item.id} data-kind={p.action.kind}
        className={`desk-todo -mx-2 flex min-h-11 items-center gap-2 border-b border-(--color-border) px-2 last:border-b-0 ${p.action.kind === 'done' ? 'bg-[color-mix(in_srgb,var(--color-done)_10%,transparent)]' : 'bg-(--color-surface-2)'}`}>
        <span className={`grid w-4 shrink-0 place-items-center ${p.action.kind === 'done' ? 'text-(--color-done)' : 'text-(--color-text-dim)'}`} aria-hidden="true">
          {p.action.kind === 'done' ? <>&#10003;</> : p.action.kind === 'dismiss' ? <>&#10005;</> : SNOOZE_ICON}
        </span>
        <Text fz={13} c="dimmed" truncate className="min-w-0 flex-1" title={item.text}>{`${actionLabel(p.action)}: ${item.text}`}</Text>
        {p.sent ? <Loader size={14} className="mx-3" />
          // a text button of the line's height; on a touch screen it takes taps over the row's whole height (44px, the
          // row's least) and to its edge, past what is drawn (its ::after, out of the box Mantine clips: Mantine's ::before
          // is its loading overlay, which takes no taps)
          : <Button ref={undo} size="compact-xs" variant="subtle" fz={13} data-action="todo-undo" onClick={() => setPending(key)}
            className="shrink-0 touch:overflow-visible touch:after:absolute touch:after:-inset-x-2 touch:after:-inset-y-3">Undo</Button>}
      </div>
    );
  }
  // its menu's actions, which its sheet has too, in their parts
  const groups: RowAction[][] = [
    [{ action: 'todo-done', icon: <span className="w-4 text-center" aria-hidden="true">&#10003;</span>, label: 'Mark done', run: () => take({ kind: 'done' }) },
      { action: 'todo-dismiss', icon: <span className="w-4 text-center" aria-hidden="true">&#10005;</span>, label: 'Dismiss', sub: 'Not needed: no follow-up',
        run: () => take({ kind: 'dismiss' }) }],
    [{ action: 'todo-snooze', icon: SNOOZE_ICON, label: 'Snooze…', sub: 'Remind me later',
      panel: (inMenu: boolean) => <SnoozeChoices item={item} now={now} menu={inMenu} snooze={(due) => take({ kind: 'snooze', due })} /> }],
    review ? [
      { action: 'todo-review-open', icon: REVIEW_ICON, label: 'Open review', sub: 'The PR in crit, in a tab', run: () => { void openReview({ desk, url: item.url! }); } },
      { action: 'todo-review-stop', icon: <span className="w-4" />, label: 'Stop review', sub: 'Ends it; nothing is sent', run: () => { void stopReview(review.id); } },
    ] : canReviewPR(store.appState, item.url)
      ? [{ action: 'todo-review', icon: REVIEW_ICON, label: 'Review diff', sub: 'The PR in crit, in a tab', run: () => { void openReview({ desk, url: item.url! }); } }] : [],
    [...from ? [{ action: 'todo-show', icon: icon(SHOW), label: 'Show in chat', sub: 'The post it came from', run: () => showTodoSource(desk, from, close) }] : [],
      ...ask ? [{ action: 'todo-ask', icon: icon(BUBBLE), label: 'Ask the orchestrator', sub: off ? 'Answer its question first' : undefined, disabled: off, away: true, run: ask }] : []],
  ].filter((g) => g.length);
  // what a swipe left uncovers: its own colors, white on each (Snooze's blue darkened, for its words)
  const uncovered = 'flex-1 px-1 text-center text-[13px] font-semibold text-white';
  return (<>
    <Menu {...menu} width={312} middlewares={{ size: true }}>
      {/* a line under each but the list's last, so items of two or three lines don't run together; the vertical is the
          list's scroll, the horizontal the swipe's (touch-action) */}
      <div ref={sw.ref} {...sw.handlers} className="group/sw relative -mx-2 touch-pan-y touch-pinch-zoom overflow-hidden border-b border-(--color-border) last:border-b-0
        touch:select-none touch:[-webkit-touch-callout:none]">
        <div className="absolute inset-0 hidden items-center gap-2 bg-[color-mix(in_srgb,var(--color-done)_25%,var(--color-surface))] px-4 text-[14px] font-semibold
          text-(--color-done) group-data-armed/sw:bg-(--color-done) group-data-armed/sw:text-white group-data-[swipe=right]/sw:flex" aria-hidden="true">&#10003; Done</div>
        <div ref={sw.acts} data-todo-acts={item.id} className="absolute inset-y-0 right-0 hidden w-[min(13.5rem,calc(100%-1.5rem))] group-data-[swipe=left]/sw:flex">
          <UnstyledButton data-action="swipe-snooze" className={`${uncovered} bg-[color-mix(in_srgb,var(--color-accent)_50%,var(--color-bg))]`}
            onClick={() => { sw.shut(); setSnoozing(true); }}>Snooze</UnstyledButton>
          <UnstyledButton data-action="swipe-dismiss" className={`${uncovered} bg-(--color-idle)`} onClick={() => take({ kind: 'dismiss' })}>Dismiss</UnstyledButton>
          <UnstyledButton data-action="swipe-more" className={`${uncovered} bg-(--color-surface-2)`} onClick={() => { sw.shut(); sheet.show(); }}>More</UnstyledButton>
        </div>
        <Menu.Target>
          <div {...ROW_TARGET} ref={row} data-todo={item.id}
            className={`desk-todo relative flex min-h-11 items-center gap-2 px-2 py-1.5 group-data-[swipe]/sw:bg-(--color-surface) ${ROW_CLASS}`}>
            <UnstyledButton data-action="todo-check" aria-label="Mark done" title="Mark done" onClick={(e) => { own(e); take({ kind: 'done' }); }}
              className="group/ck -my-1.5 -ml-1.5 -mr-1 grid h-11 w-8 shrink-0 place-items-center self-start mouse:hidden">
              <span className="grid size-[18px] place-items-center rounded-full border-[1.5px] border-(--color-text-dim) text-[11px] leading-none text-transparent group-hover/ck:border-(--color-done) group-hover/ck:text-(--color-done)" aria-hidden="true">&#10003;</span>
            </UnstyledButton>
            <div className="relative min-w-0 flex-1">
              <Text fz={14} className="break-words">{item.text}</Text>
              {item.note && <Text fz={12} c="dimmed" lineClamp={2} className="wrap-anywhere" title={item.note} data-todo-note="">{item.note}</Text>}
              {(item.agent || link || due) && (
                <Group gap={10} className="text-[12px]">
                  {item.agent && <Anchor component="button" fz={12} data-agent={item.agent} onClick={(e) => { own(e); openWorker(item.agent!, desk, null, close); }}>{item.agent}</Anchor>}
                  {link && <Anchor href={item.url!} target="_blank" rel="noopener noreferrer" fz={12} className="wrap-anywhere" data-link={link} onClick={own}>{`${link} ↗`}</Anchor>}
                  {due && <Text span fz={12} fw={due.past ? 600 : undefined} c={due.past ? 'blocked' : 'dimmed'} data-due={due.past ? 'past' : 'later'}>{due.past ? `due ${due.text}` : due.text}</Text>}
                  {review && <ReviewMark />}
                </Group>
              )}
              {/* an agent row's buttons (RowIcons), at its x: over the row's right end, on its first line, on what it hovers,
                  from the row's color: ⋯ is the row's own tap */}
              <RowIcons className="absolute top-0 -right-1 bg-[linear-gradient(to_right,transparent,var(--color-border)_12px)] pl-4">
                <RowIcon data-action="todo-row-done" label="Mark done" onClick={(e) => { own(e); take({ kind: 'done' }); }}>{icon(CHECK, 14)}</RowIcon>
                <RowIcon data-action="todo-more" label="More: snooze, dismiss…" title="Snooze, dismiss…">{icon(DOTS, 14)}</RowIcon>
              </RowIcons>
            </div>
          </div>
        </Menu.Target>
      </div>
      {/* the Menu's width: Snooze…'s choices', open or not, so Snooze… stays where it was tapped as they open under it; no
          wider or taller than the room it has (its size middleware): with them out, it scrolls */}
      <Menu.Dropdown data-todo-menu={item.id} className="overflow-y-auto"><RowMenuItems groups={groups} leave={leave} /></Menu.Dropdown>
    </Menu>
    {snoozing && <Snooze item={item} now={now} close={() => setSnoozing(false)} snooze={(due) => take({ kind: 'snooze', due })} />}
    {sheet.open && <RowSheet title={item.text} note={item.note} label={`To-do: ${item.text}`} hook={{ 'data-todo-sheet': item.id }} groups={groups} close={sheet.close} />}
  </>);
}

// A swipe's Snooze: its choices under the item, where the finger was, with ✕.
function Snooze({ item, now, close, snooze }: { item: TodoItem; now: number; close: () => void; snooze: (due: number) => void }) {
  return (
    <div data-snooze-panel={item.id} className="-mx-2 border-b border-(--color-border) px-2 pb-2.5">
      <Group justify="space-between" wrap="nowrap">
        <Text fz={12} fw={600} c="dimmed">Snooze until</Text>
        <CloseButton aria-label="Cancel snooze" data-action="snooze-cancel" onClick={close} />
      </Group>
      <SnoozeChoices item={item} now={now} menu={false} snooze={snooze} />
    </div>
  );
}

// Snooze's choices, where Snooze was picked: in the item's menu right under Snooze… (`menu`: Menu.Items, so the arrows go
// through them as through the rest, and Escape closes the menu, the focus back on the item), in its sheet under Snooze…, or
// under the item for a swipe's Snooze. The presets (snoozeChoices, each with the day and time it comes to, whenLabel: at
// 01:30 "tomorrow morning" alone says too little), then Pick a date & time…, which opens a day (the browser's date field)
// and a time of day, 24-hour as the app writes it (a text field: the browser's own time field is 12-hour in some
// languages), tomorrow morning's to start with; Enter in either or Snooze takes it. A pick puts the item off (`snooze`:
// its row says so with Undo, then PATCH …/todos/:id {due}): the State push moves it under Later. The presets follow the
// minute's clock (`now`: useMinute's), so choices left open go on saying what each comes to.
function SnoozeChoices({ item, now, menu, snooze }: { item: TodoItem; now: number; menu: boolean; snooze: (due: number) => void }) {
  const choices = snoozeChoices(now);
  // A preset as it is picked: the time it shows. Where the clock missed a tick (two minutes or more behind: a phone just
  // woken; a tick a moment late is not that), "In 1 hour" is worked out again, an hour from the tap; a named one stays the
  // time it shows.
  const pick = (c: { at: number; hours?: number }): number =>
    c.hours && Date.now() - now >= 2 * 60_000 ? hoursFrom(Date.now(), c.hours) : c.at;
  const [own, setOwn] = useState(false);
  const day = useRef<HTMLInputElement>(null);
  const time = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const at = (due: number): void => {
    if (Number.isNaN(due)) setError('Pick a day, and a time as 18:30.');
    else if (due > Date.now()) snooze(due);
    else setError('Pick a time ahead.');
  };
  const morning = localInput(nextMorning(now));
  // one choice: in the menu a Menu.Item that leaves the menu open (a pick turns the item into its line with Undo, the menu
  // gone with it; one refused says why under them), else a button; where a label and its day do not fit on one line (a
  // 320px phone), the day goes under it, whole
  const choice = (label: string, right: ReactNode, onClick: () => void, hook: Record<string, unknown>): ReactNode => menu
    ? <Menu.Item key={label} {...ROW_ITEM} closeMenuOnClick={false} leftSection={<span className="w-4" />} rightSection={right} onClick={onClick} {...hook}>{label}</Menu.Item>
    : <Button key={label} variant="default" fullWidth justify="space-between" fw={500} onClick={onClick} {...hook}
      classNames={{ root: 'h-auto min-h-11 py-1.5', inner: 'flex-wrap gap-x-2.5', label: 'overflow-visible', section: 'ms-0' }} rightSection={right}>{label}</Button>;
  return (
    <div data-snooze={item.id} className={menu ? 'border-l-2 border-(--color-border) ms-4' : 'flex flex-col gap-1.5'}>
      {choices.map((c) => choice(c.label, <Text span fz={13} c="dimmed">{whenLabel(c.at)}</Text>, () => at(pick(c)), { 'data-snooze-at': c.at }))}
      {choice('Pick a date & time…', panelMark(own), () => setOwn(!own), { 'data-action': 'snooze-own', 'aria-expanded': own })}
      {own && (
        // the arrows in a field are the field's (a day's parts), not the menu's
        <form data-snooze-form="" className={`flex flex-wrap justify-end gap-1.5 ${menu ? 'px-3 py-1.5' : ''}`}
          onSubmit={(e) => { e.preventDefault(); at(dayAt(day.current!.value, time.current!.value)); }}
          onKeyDown={(e) => { if (e.target instanceof HTMLInputElement && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) e.stopPropagation(); }}>
          <TextInput type="date" ref={day} className="min-w-36 flex-1" aria-label="Snooze until: the day" data-snooze-day=""
            defaultValue={morning.slice(0, 10)} min={localInput(now).slice(0, 10)} />
          <TextInput ref={time} className="w-20" aria-label="Snooze until: the time, 24-hour" data-snooze-time="" inputMode="numeric"
            placeholder="18:30" defaultValue={morning.slice(11)} />
          <Button type="submit" data-action="snooze-at">Snooze</Button>
        </form>
      )}
      {error && <Text fz={12} c="red" mt={6} px={menu ? 12 : 0} data-snooze-error="">{error}</Text>}
    </div>
  );
}
