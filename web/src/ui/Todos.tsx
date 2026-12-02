/**
 * ui/Todos.tsx — what waits on the user at a Desk, and its to-do list. Each Desk's "needs you" count (needsYou): the
 * badge on its square on the rail of Desks (ui/Sidebar.tsx: the PC's sidebar, a phone's drawer), and on a phone the
 * topbar's "Needs you · n" (ui/DeskDrawer.tsx's NeedsOpen, on a running Desk and a stopped one alike), which opens that
 * drawer. The Desk's column (ui/DeskPanel.tsx, beside the rail) lists it (NeedsList): its account's blocked agents, its
 * orchestrator's own question (answered below the chat) and the to-do list, what its orchestrator wrote down (todos.ts);
 * under Other the blocked agents outside any Desk. An item due later waits
 * under Later until its time. At rest an item has no button but its ○ (a touch screen's). With a mouse (app.css's `mouse`:
 * a pointer that hovers, whatever the width) an item hovered or focused shows ✓ Done and ⋯ (its menu) on its first line's
 * right end; on a touch screen ○ at its left, Mark done at a tap, does instead, and a swipe right ticks it off, a swipe left
 * uncovers Snooze, Dismiss and More, a long press opens its sheet of actions (swipe.ts reads the finger). A tap on an item
 * opens its menu, in three parts: closing it, Mark done ticks it off (DELETE
 * …/todos/:id, the State push then drops it; a running headless Desk takes up what follows) and Dismiss drops it undone
 * (…?dismiss=1: its orchestrator is told it isn't needed, so no next step follows, and a PR's item isn't taken for a
 * merge); putting it off, Snooze… opens its panel under it (a preset or a day and time: PATCH …/todos/:id {due}; it waits
 * under Later, out of the needs-you count, and comes back with a reminder then; its orchestrator isn't told); and on a
 * running Desk talking about it, Ask the orchestrator puts its quote into the composer (transcript.ts's todoQuote: its
 * text, id, worker and link). Done, Dismiss and Snooze turn the item into a line saying so with Undo for todos.ts's
 * UNDO_WINDOW (5 s), and only then is the request sent: an Undo sends nothing (`act`). A link shows a GitHub PR's
 * repository and number, any other its host (todos.ts's linkLabel); an agent's name opens it (openAgentNamed).
 */
import { Anchor, Badge, Button, CloseButton, Drawer, Group, Loader, Menu, Stack, Text, TextInput, UnstyledButton } from '@mantine/core';
import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject, type SyntheticEvent, type TouchEvent as ReactTouchEvent } from 'react';
import { apiDelete, apiPatch } from '../api.ts';
import { deskSummary, orchestratorStatus, type DashboardCard, type DeskSummary } from '../dashboard-group.ts';
import { openAgentNamed } from '../nav.ts';
import { showToast } from '../notify.ts';
import { findPane, store } from '../store.ts';
import { gesture, LONG_PRESS, swipeEnd, type Gesture, type Point } from '../swipe.ts';
import { actionLabel, hoursFrom, linkLabel, localInput, nextMorning, snoozeChoices, splitTodos, todoDue, todoRequest, UNDO_WINDOW, whenLabel, type TodoAction } from '../todos.ts';
import type { AppState, OrchestratorView, TodoItem } from '../types.ts';
import { canReviewPR, openReview, ReviewMark, runningReview, stopReview } from './Review.tsx';
import { AgentRow, agentCards, orchestratorLabel, ROW_CLASS, ROW_ITEM, ROW_TARGET, useRowMenu } from './Dashboard.tsx';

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

// What the user did to an item (Done, Dismiss, Snooze), by `<desk>/<id>`, until it is over: on its row with Undo for
// UNDO_WINDOW, then its request on its way (`sent`). Here, not in its row: one acted on in a drawer that then closes, or
// under a Desk no longer on show, still goes. An Undo (`setPending(key)`) clears its timer: nothing is sent.
interface Pending { action: TodoAction; sent: boolean; timer?: ReturnType<typeof setTimeout> }
const pending = new Map<string, Pending>();
const listeners = new Set<() => void>();
function setPending(key: string, p?: Pending): void {
  if (p) pending.set(key, p);
  else { clearTimeout(pending.get(key)?.timer); pending.delete(key); }
  for (const l of listeners) l();
}
const subscribe = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const usePending = (key: string): Pending | undefined => useSyncExternalStore(subscribe, () => pending.get(key));

const FAILED = { done: 'Could not tick it off', dismiss: 'Could not dismiss it', snooze: 'Could not snooze it' };

/** `action` on item `id` of Desk `desk`: its row says so with Undo, and its request goes once UNDO_WINDOW is over. Done
 *  and dismissed, its row stays (sent) until the State push drops the item; snoozed, it is itself again until the push
 *  moves it under Later; a failure puts it back and says so; a 404 is one gone already (its orchestrator ticked it off). */
function act(desk: string, id: string, action: TodoAction): void {
  const key = `${desk}/${id}`;
  setPending(key, { action, sent: false, timer: setTimeout(() => { void send(); }, UNDO_WINDOW) });
  async function send(): Promise<void> {
    setPending(key, { action, sent: true });
    const r = todoRequest(desk, id, action);
    try {
      await (r.body ? apiPatch(r.path, r.body) : apiDelete(r.path));
      if (action.kind === 'snooze') setPending(key);
    } catch (err) {
      if ((err as { status?: number }).status === 404) return;
      setPending(key);
      showToast(FAILED[action.kind], (err as Error).message);
    }
  }
}

/** The focus went with what it was on (○, a menu's item, a preset, Undo: each gone as its row changed). */
const focusLost = (): boolean => !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;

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

/** One of an item's actions, as its menu and its sheet show them: `away`, it takes the focus elsewhere (Ask: the composer). */
interface RowAction { action: string; icon: ReactNode; label: string; sub?: string; disabled?: boolean; away?: boolean; run: () => void }

// A finger on an item (a touch screen's): a swipe right past swipe.ts's DONE_AT of its width ticks it off, a swipe left
// uncovers Snooze, Dismiss and More under it (they stay out until a tap anywhere puts them away), a long press opens its
// sheet; a vertical move is the list's scroll, and a still tap its click (its menu). The face (`face`: the row itself)
// follows the finger by its style alone, never drawn anew while the finger is down: a row replaced under it would lose the
// touch's end, and the tap after it with it. That end is cancelled after a press or a swipe (no click follows it: the sheet
// now under the finger would take it). Nothing waits for a click that may never come. `wrapRef` holds what a swipe uncovers
// (its data-swipe: right or left, data-armed: past DONE_AT), `acts` the actions on its left.
function useSwipe(face: RefObject<HTMLDivElement | null>, done: () => void, press: () => void) {
  const wrap = useRef<HTMLDivElement>(null);
  const acts = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false); // its actions out
  const touch = useRef<{ from: Point; at: Point; g: Gesture; base: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const off = useRef(0); // where the face is, px across (right positive)
  const width = (): number => wrap.current?.offsetWidth ?? 0;
  const actsWidth = (): number => acts.current?.offsetWidth ?? 0;

  /** The face `to` px across, sliding there or (`slide` false) under the finger. */
  const place = (to: number, slide: boolean): void => {
    off.current = to;
    const w = wrap.current, f = face.current;
    if (!w || !f) return;
    f.style.transition = slide ? 'transform 150ms ease-out' : 'none';
    f.style.transform = to ? `translateX(${to}px)` : '';
    if (to) w.dataset.swipe = to > 0 ? 'right' : 'left';
    else setTimeout(() => { if (!off.current && !touch.current) delete w.dataset.swipe; }, 200); // what it uncovered, once covered again
    w.toggleAttribute('data-armed', swipeEnd(to, width()) === 'done');
  };
  const shut = (): void => { place(0, true); setOpen(false); };
  // across, from where the touch began: left as far as its actions, right as far as its width
  const move = (dx: number): void => {
    const to = touch.current!.base + dx;
    if (to < 0 && wrap.current) wrap.current.dataset.swipe = 'left'; // shown, to be measured
    place(to < 0 ? Math.max(to, -actsWidth()) : Math.min(to, width()), false);
  };
  const step = (p: Point): void => {
    const s = touch.current;
    if (!s) return;
    const was = s.g;
    s.g = gesture(was, s.from, p);
    s.at = p;
    if (s.g !== 'still') clearTimeout(s.timer);
    if (s.g === 'swipe') move(p.x - s.from.x);
    if (s.g === 'press' && was !== 'press') { if (s.base) shut(); press(); }
  };
  const cancel = (): void => {
    const s = touch.current;
    if (!s) return;
    touch.current = null;
    clearTimeout(s.timer);
    if (s.g === 'swipe') place(s.base, true);
  };
  const at = (t: { clientX: number; clientY: number }, ms: number): Point => ({ x: t.clientX, y: t.clientY, t: ms });
  useEffect(() => () => clearTimeout(touch.current?.timer), []);
  // Its moves, on the wrap itself (React's touchmove is passive): once a swipe's or a press's, cancelled, so the
  // browser starts no scroll, nor the fling a fast swipe would leave going: Chrome takes the next tap (one 300ms after the
  // lift, not one 600ms after, over CDP) to stop a fling, and a Dismiss tapped right after the swipe that uncovered it did
  // nothing (H9.swipe).
  const moved = useRef(step);
  moved.current = step;
  const wrapRef = useCallback((el: HTMLDivElement | null) => {
    wrap.current = el;
    if (!el) return;
    const own = (e: TouchEvent): void => {
      if (e.touches.length !== 1) return;
      moved.current(at(e.touches[0], e.timeStamp));
      const g = touch.current?.g;
      if (e.cancelable && (g === 'swipe' || g === 'press')) e.preventDefault();
    };
    el.addEventListener('touchmove', own, { passive: false });
    // gone (its row is its line with Undo now), it starts afresh if that comes back: no actions out, no offset
    return () => { el.removeEventListener('touchmove', own); wrap.current = null; off.current = 0; setOpen(false); };
  }, []);
  // out, they go at a tap anywhere else
  useEffect(() => {
    if (!open) return;
    const away = (e: Event): void => { if (!wrap.current?.contains(e.target as Node)) shut(); };
    addEventListener('pointerdown', away, true);
    return () => removeEventListener('pointerdown', away, true);
  }, [open]);
  const handlers = {
    onTouchStart: (e: ReactTouchEvent): void => {
      cancel(); // a second finger: neither is a gesture
      if (e.touches.length !== 1 || acts.current?.contains(e.target as Node)) return;
      const p = at(e.touches[0], e.timeStamp);
      const s = { from: p, at: p, g: 'still' as Gesture, base: off.current, timer: setTimeout(() => { if (touch.current === s) step({ ...s.at, t: s.from.t + LONG_PRESS }); }, LONG_PRESS) };
      touch.current = s;
    },
    onTouchEnd: (e: ReactTouchEvent): void => {
      const s = touch.current;
      if (!s || e.touches.length) return;
      const lift = e.changedTouches[0];
      step(lift ? at(lift, e.timeStamp) : { ...s.at, t: e.timeStamp }); // a press its timer was late for, too
      touch.current = null;
      clearTimeout(s.timer);
      if (s.g === 'press') e.preventDefault();
      else if (s.g === 'swipe') {
        e.preventDefault();
        const end = swipeEnd(off.current, width());
        if (end === 'done') { off.current = 0; setOpen(false); done(); } // its row is its line with Undo now
        else if (end === 'open') { place(-actsWidth(), true); setOpen(true); }
        else shut();
      } else if (s.g === 'still' && s.base) { e.preventDefault(); shut(); } // a tap on it, its actions out: they go, no menu
    },
    onTouchCancel: cancel,
    onContextMenu: (e: SyntheticEvent): void => { if (touch.current) e.preventDefault(); }, // the touch screen's own long-press menu
  };
  return { wrapRef, acts, shut, handlers };
}

// An item is one target, as an agent row is (Dashboard.tsx's useRowMenu, ROW_TARGET, ROW_CLASS): a tap or a click on it (not
// on ○, its worker, its link or its buttons, which are theirs), or Enter/Space on it, opens its menu under it: Mark done and
// Dismiss, then Snooze…, then for a GitHub PR where the PC has crit Review diff (ui/Review.tsx; while its review runs,
// ReviewMark on the item and Open review and Stop review), then on a running Desk Ask the orchestrator (off while its
// question is open), a divider between each; the arrow keys move in it, Escape closes it (just it: a drawer the item is in,
// ui/DeskDrawer.tsx, leaves an Escape from inside a menu to the menu). The menu stays in the item's DOM, so the drawer of
// Desks stays open over a Mark done. At rest an item shows what it is and no button (no ⋮). Ask's quote focuses the
// composer: the menu then doesn't put the focus back on the item (`leave`). Snooze…'s panel comes right after the item, so
// Tab goes on into it; it is in the list, not a modal.
// With a mouse (app.css's `mouse`: a pointer that hovers, whatever the width), the item hovered, focused from the keyboard
// (then Tab goes on to them) or with its menu open shows ✓ Done and ⋯ (its menu) over its right end, on its first line, the
// row's height as it was; on a touch screen, which has no hover, ○ at its left ticks it off instead, and a finger swipes it
// or presses it long (useSwipe): its sheet (TodoSheet) has its menu's actions. Done, Dismiss and Snooze turn it into a line
// that says so with Undo (`act`): the focus, gone with what was pressed, goes onto Undo, and from there back onto the item.
function Todo({ desk, item, now, ask, off }: { desk: string; item: TodoItem; now: number; ask?: () => void; off: boolean }) {
  const key = `${desk}/${item.id}`;
  const p = usePending(key);
  const [menu, leave] = useRowMenu();
  const [snoozing, setSnoozing] = useState(false);
  const [sheet, setSheet] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  const was = useRef(!!p);
  useEffect(() => {
    if (was.current !== !!p && focusLost()) (p ? undo : row).current?.focus();
    was.current = !!p;
  }, [p]);
  // a done or dismiss sent is over once its row goes (the State push dropped the item)
  useEffect(() => () => { if (pending.get(key)?.sent) setPending(key); }, [key]);
  const link = item.url ? linkLabel(item.url) : null;
  const review = item.url ? runningReview(store.appState, { desk, url: item.url }) : null;
  const due = item.due != null ? todoDue(item.due, now) : null;
  const take = (a: TodoAction): void => { setSnoozing(false); act(desk, item.id, a); };
  const sw = useSwipe(row, () => take({ kind: 'done' }), () => setSheet(true));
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
          : <Button ref={undo} variant="default" data-action="todo-undo" onClick={() => setPending(key)}>Undo</Button>}
      </div>
    );
  }
  // its menu's actions, which its sheet has too, in their parts
  const groups: RowAction[][] = [
    [{ action: 'todo-done', icon: <span className="w-4 text-center" aria-hidden="true">&#10003;</span>, label: 'Mark done', run: () => take({ kind: 'done' }) },
      { action: 'todo-dismiss', icon: <span className="w-4 text-center" aria-hidden="true">&#10005;</span>, label: 'Dismiss', sub: 'Not needed: no follow-up',
        run: () => take({ kind: 'dismiss' }) }],
    [{ action: 'todo-snooze', icon: SNOOZE_ICON, label: 'Snooze…', sub: 'Remind me later', run: () => setSnoozing(true) }],
    review ? [
      { action: 'todo-review-open', icon: REVIEW_ICON, label: 'Open review', sub: 'The PR in crit, in a tab', run: () => { void openReview({ desk, url: item.url! }); } },
      { action: 'todo-review-stop', icon: <span className="w-4" />, label: 'Stop review', sub: 'Ends it; nothing is sent', run: () => { void stopReview(review.id); } },
    ] : canReviewPR(store.appState, item.url)
      ? [{ action: 'todo-review', icon: REVIEW_ICON, label: 'Review diff', sub: 'The PR in crit, in a tab', run: () => { void openReview({ desk, url: item.url! }); } }] : [],
    ask ? [{ action: 'todo-ask', icon: ASK_ICON, label: 'Ask the orchestrator', sub: off ? 'Answer its question first' : undefined, disabled: off, away: true, run: ask }] : [],
  ].filter((g) => g.length);
  // what a swipe left uncovers: its own colors, white on each (Snooze's blue darkened, for its words)
  const uncovered = 'flex-1 px-1 text-center text-[13px] font-semibold text-white';
  return (<>
    <Menu {...menu}>
      {/* a line under each but the list's last, so items of two or three lines don't run together; the vertical is the
          list's scroll, the horizontal the swipe's (touch-action) */}
      <div ref={sw.wrapRef} {...sw.handlers} className="group/sw relative -mx-2 touch-pan-y touch-pinch-zoom overflow-hidden border-b border-(--color-border) last:border-b-0
        touch:select-none touch:[-webkit-touch-callout:none]">
        <div className="absolute inset-0 hidden items-center gap-2 bg-[color-mix(in_srgb,var(--color-done)_25%,var(--color-surface))] px-4 text-[14px] font-semibold
          text-(--color-done) group-data-armed/sw:bg-(--color-done) group-data-armed/sw:text-white group-data-[swipe=right]/sw:flex" aria-hidden="true">&#10003; Done</div>
        <div ref={sw.acts} data-todo-acts={item.id} className="absolute inset-y-0 right-0 hidden w-[min(13.5rem,calc(100%-1.5rem))] group-data-[swipe=left]/sw:flex">
          <UnstyledButton data-action="swipe-snooze" className={`${uncovered} bg-[color-mix(in_srgb,var(--color-accent)_50%,var(--color-bg))]`}
            onClick={() => { sw.shut(); setSnoozing(true); }}>Snooze</UnstyledButton>
          <UnstyledButton data-action="swipe-dismiss" className={`${uncovered} bg-(--color-idle)`} onClick={() => take({ kind: 'dismiss' })}>Dismiss</UnstyledButton>
          <UnstyledButton data-action="swipe-more" className={`${uncovered} bg-(--color-surface-2)`} onClick={() => { sw.shut(); setSheet(true); }}>More</UnstyledButton>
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
              {(item.agent || link || due) && (
                <Group gap={10} className="text-[12px]">
                  {item.agent && <Anchor component="button" fz={12} data-agent={item.agent} onClick={(e) => { own(e); openAgentNamed(item.agent!); }}>{item.agent}</Anchor>}
                  {link && <Anchor href={item.url!} target="_blank" rel="noopener noreferrer" fz={12} className="wrap-anywhere" data-link={link} onClick={own}>{`${link} ↗`}</Anchor>}
                  {due && <Text span fz={12} fw={due.past ? 600 : undefined} c={due.past ? 'blocked' : 'dimmed'} data-due={due.past ? 'past' : 'later'}>{due.past ? `due ${due.text}` : due.text}</Text>}
                  {review && <ReviewMark />}
                </Group>
              )}
              {/* over the row's right end, centred on its first line (its line's height, 14px text's: a button taller than it
                  overflows it evenly), on what it hovers, from the row's color: ⋯ is the row's own tap */}
              <span className="absolute top-0 -right-1 hidden h-[1lh] items-center gap-1 bg-[linear-gradient(to_right,transparent,var(--color-border)_12px)] pl-4 text-[14px]
                mouse:group-hover:flex mouse:group-focus-visible:flex mouse:group-has-focus-visible:flex mouse:group-data-expanded:flex">
                <Button size="compact-sm" color="done" data-action="todo-row-done" onClick={(e) => { own(e); take({ kind: 'done' }); }}>&#10003; Done</Button>
                <Button size="compact-sm" variant="default" data-action="todo-more" aria-label="More: snooze, dismiss…" title="Snooze, dismiss…">&#8943;</Button>
              </span>
            </div>
          </div>
        </Menu.Target>
      </div>
      <Menu.Dropdown data-todo-menu={item.id}>
        {groups.map((g, i) => (
          <Fragment key={g[0].action}>
            {i > 0 && <Menu.Divider />}
            {g.map((a) => (
              <Menu.Item key={a.action} {...ROW_ITEM} leftSection={a.icon} data-action={a.action} disabled={a.disabled} onClick={() => { if (a.away) leave(); a.run(); }}>
                {a.label}
                {a.sub && <Text fz={12} c="dimmed">{a.sub}</Text>}
              </Menu.Item>
            ))}
          </Fragment>
        ))}
      </Menu.Dropdown>
    </Menu>
    {snoozing && <Snooze item={item} now={now} close={() => setSnoozing(false)} snooze={(due) => take({ kind: 'snooze', due })} />}
    {sheet && <TodoSheet item={item} groups={groups} close={(focus) => {
      setSheet(false);
      if (focus) setTimeout(() => { if (focusLost()) row.current?.focus({ preventScroll: true }); }); // where it was, unless an action moved it
    }} />}
  </>);
}

// the sheet's own content, in place of Mantine's scroll area (100vh tall): as tall as its actions
const Plain = ({ children }: { children?: ReactNode }) => <>{children}</>;

// An item's sheet (a long press's, a swipe's More): its menu's actions (`groups`) from the screen's bottom, over the list
// and the screen dimmed, the item's text over them; Cancel, a tap on the dimmed screen or Escape closes it (Mantine's:
// data-modal-backdrop keeps a drawer under it, ui/DeskDrawer.tsx's or an agent's, from closing on the same Escape), as an
// action does, the focus then back on the item (`close`'s true) unless the action took it (an Ask: the composer).
function TodoSheet({ item, groups, close }: { item: TodoItem; groups: RowAction[][]; close: (focus: boolean) => void }) {
  return (
    <Drawer.Root opened onClose={() => close(true)} position="bottom" lockScroll={false} returnFocus={false} scrollAreaComponent={Plain}
      classNames={{ root: 'todo-sheet', content: 'todo-sheet-content' }}>
      <Drawer.Overlay color="#000" backgroundOpacity={0.55} data-modal-backdrop />
      <Drawer.Content aria-label={`To-do: ${item.text}`} data-todo-sheet={item.id}>
        {/* where the focus starts: not an action (its ring would show) */}
        <Text fz={13} c="dimmed" truncate px={16} pt={14} pb={6} tabIndex={-1} data-autofocus className="outline-none">{item.text}</Text>
        {groups.map((g, i) => (
          <Fragment key={g[0].action}>
            {i > 0 && <div className="my-1 border-t border-(--color-border)" />}
            {g.map((a) => (
              <UnstyledButton key={a.action} data-action={a.action} disabled={a.disabled} onClick={() => { close(!a.away); a.run(); }}
                className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-[16px] hover:bg-(--color-border) active:bg-(--color-border) disabled:cursor-not-allowed disabled:opacity-50">
                {a.icon}
                <span>{a.label}{a.sub && <Text fz={12} c="dimmed">{a.sub}</Text>}</span>
              </UnstyledButton>
            ))}
          </Fragment>
        ))}
        <UnstyledButton data-action="todo-sheet-cancel" onClick={() => close(true)}
          className="mt-1 flex min-h-12 w-full items-center justify-center text-[16px] text-(--color-text-dim) hover:bg-(--color-border) active:bg-(--color-border)">Cancel</UnstyledButton>
      </Drawer.Content>
    </Drawer.Root>
  );
}

// Snooze…'s panel, under its item: the presets (snoozeChoices, each with the day and time it comes to, whenLabel: at 01:30
// "tomorrow morning" alone says too little) and a day and time of one's own (tomorrow morning's to start with). A pick
// puts the item off (`snooze`: its row says so with Undo, then PATCH …/todos/:id {due}): the State push moves it under
// Later. The presets follow the minute's clock (`now`: useMinute's), so a panel left open goes on saying what each comes to.
function Snooze({ item, now, close, snooze }: { item: TodoItem; now: number; close: () => void; snooze: (due: number) => void }) {
  const choices = snoozeChoices(now);
  // A preset as it is picked: the time it shows. Where the panel's clock missed a tick (two minutes or more behind: a phone
  // just woken; a tick a moment late is not that), "In 1 hour" is worked out again, an hour from the tap; a named one stays
  // the time it shows.
  const pick = (c: { at: number; hours?: number }): number =>
    c.hours && Date.now() - now >= 2 * 60_000 ? hoursFrom(Date.now(), c.hours) : c.at;
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const at = (due: number): void => {
    if (due > Date.now()) snooze(due);
    else setError('Pick a time ahead.'); // NaN too: an input left empty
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
          <Button key={c.label} variant="default" fullWidth justify="space-between" fw={500} data-snooze-at={c.at}
            classNames={{ root: 'h-auto min-h-11 py-1.5', inner: 'flex-wrap gap-x-2.5', label: 'overflow-visible', section: 'ms-0' }}
            rightSection={<Text span fz={13} c="dimmed">{whenLabel(c.at)}</Text>} onClick={() => at(pick(c))}>{c.label}</Button>
        ))}
        {/* the date and time need about 14rem: in a PC's narrow Desk column, Snooze goes under them */}
        <Group gap={6} justify="flex-end">
          <TextInput type="datetime-local" className="min-w-56 flex-1" ref={input} aria-label="Snooze until, a day and time" data-snooze-input=""
            defaultValue={localInput(nextMorning(now))} min={localInput(now)} />
          <Button data-action="snooze-at" onClick={() => at(new Date(input.current!.value).getTime())}>Snooze</Button>
        </Group>
      </Stack>
      {error && <Text fz={12} c="red" mt={6} data-snooze-error="">{error}</Text>}
    </div>
  );
}
