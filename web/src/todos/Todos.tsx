/**
 * todos/Todos.tsx — what waits on the user at a Desk: its count (needsYou: on its square, and a phone's "Needs you · n")
 * and its list in the Desk's column (NeedsList: its question, its blocked agents, its to-do list). A to-do item
 * (todos.ts) due later waits under Later until its time. A tap on an item opens its menu: Mark done and Dismiss (undone, not needed: its orchestrator takes no next step), Snooze… (under Later until then, its
 * orchestrator not told), then Review diff, Show in chat and Ask the orchestrator where they apply. With a mouse it shows
 * ✓ and ⋯ on hover or focus; on a touch screen ○ ticks it off, a swipe right is Done, a swipe left uncovers Snooze,
 * Dismiss and More, a long press opens its sheet. Done, Dismiss and Snooze turn the item into a line with Undo, and the
 * request goes only once todos.ts's UNDO_WINDOW is over (`act`): an Undo sends nothing, so an undone done never wakes the
 * Desk. Meanwhile the item is out of every count (openTodos), back in at an Undo or a failure.
 */
import {
  Anchor,
  Badge,
  Button,
  CloseButton,
  Group,
  Loader,
  Menu,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from '@mantine/core';
import { type ReactNode, type SyntheticEvent, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { openTopic, openWorker } from '../app/nav.ts';
import { chatTime } from '../chat/ChatItem.tsx';
import { showTodoSource } from '../chat/Message.tsx';
import { AgentRow, agentCards, orchestratorLabel } from '../desk/AgentRow.tsx';
import { canReviewPR, openReview, ReviewMark, runningReview, stopReview } from '../review/Review.tsx';
import { apiDelete, apiPatch } from '../shared/api.ts';
import { type DashboardCard, type DeskSummary, deskSummary, orchestratorStatus } from '../shared/dashboard-group.ts';
import { showToast } from '../shared/notify.ts';
import { focusLost, panelMark, type RowAction, RowSheet, useRowSheet, useRowTouch } from '../shared/RowTouch.tsx';
import {
  BUBBLE,
  CHECK,
  DOTS,
  icon,
  ROW_CLASS,
  ROW_ITEM,
  ROW_TARGET,
  RowIcon,
  RowIcons,
  RowMenuItems,
  useRowMenu,
} from '../shared/rows.tsx';
import {
  deskChatItems,
  deskTopics,
  emit,
  findPane,
  store,
  subscribe as subscribeState,
  useStore,
} from '../shared/store.ts';
import { TopicMark } from '../topics/Topics.tsx';
import { todoSource } from '../transcript/conversation.ts';
import type { AppState, OrchestratorView, TodoItem } from '../types.ts';
import {
  actionLabel,
  dayAt,
  hoursFrom,
  linkLabel,
  localInput,
  nextMorning,
  snoozeChoices,
  splitTodos,
  type TodoAction,
  todoDue,
  todoRequest,
  UNDO_WINDOW,
  whenLabel,
} from './todos.ts';

/** The time, again at each minute's start: an item due later comes up when its time comes and a usage limit's
 *  countdown ticks (both whole minutes), with no State push. Each wait is measured again, so a phone asleep
 *  catches up as it wakes. */
export function useMinute(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const next = (): void => {
      t = setTimeout(
        () => {
          setNow(Date.now());
          next();
        },
        60_000 - (Date.now() % 60_000),
      );
    };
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
 *  waits, the questions put off, its items due now but those acted on (openTodos). */
export function needsYou(o: OrchestratorView, state: AppState, now: number): number {
  return (
    deskSummary(agentCards(state, o), store.seenDone).blocked.length +
    (asksUser(o) ? 1 : 0) +
    putOff(o) +
    splitTodos(openTodos(o), now).now.length
  );
}

/** The count on a Desk's square (the rail's, a phone's topbar's); nothing at 0. */
export function NeedsBadge({ n }: { n: number }) {
  return n > 0 ? (
    <Badge className="desk-needs shrink-0" color="blocked" c="white" size="sm" radius="xl" px={6}>
      {n}
    </Badge>
  ) : null;
}

const head = (text: string): ReactNode => (
  <Text fz={11} fw={700} c="dimmed" tt="uppercase" lts="0.06em">
    {text}
  </Text>
);

const STORAGE_NEWEST = 'herdr_todos_newest'; // 'true': the last added item first (this device's, every Desk's); off by default
const newestFirst = (): boolean => localStorage.getItem(STORAGE_NEWEST) === 'true';

/** The to-do list's order, beside its heading: which it is, and at a click the other. */
function Order() {
  const newest = useStore(newestFirst);
  const label = `${newest ? 'Newest' : 'Oldest'} first`;
  const hint = `${label}: switch to ${newest ? 'oldest' : 'newest'} first`;
  return (
    <UnstyledButton
      className="relative -my-1.5 py-1 text-[12px] text-(--color-text-dim) hover:text-(--color-text) touch:after:absolute touch:after:-inset-x-3 touch:after:-top-3 touch:after:-bottom-1"
      data-action="todo-order"
      aria-label={hint}
      title={hint}
      onClick={() => {
        localStorage.setItem(STORAGE_NEWEST, String(!newest));
        emit();
      }}
    >
      {`${label} ⇅`}
    </UnstyledButton>
  );
}

/** What waits on the user at Desk `o` (`s`: its agents' summary): its orchestrator's question, its blocked agents (whose
 *  menu asks about one with `askAgent`) and its to-do list. */
export function NeedsList({
  o,
  s,
  now,
  ask,
  askAgent,
  close,
}: {
  o: OrchestratorView;
  s: DeskSummary;
  now: number;
  ask?: (it: TodoItem) => void;
  askAgent?: (c: DashboardCard) => void;
  close?: (focus?: boolean) => void;
}) {
  return (
    <Stack gap={12}>
      {asksUser(o) && (
        <Text
          data-asks=""
          fz={13}
          c="blocked"
          fw={600}
        >{`${orchestratorLabel(o)} is waiting for your answer, below the chat.`}</Text>
      )}
      {/* a stopped Desk has no chat: its questions wait for its Start */}
      {putOff(o) > 0 && (
        <Text data-put-off={putOff(o)} fz={13} c="blocked" fw={600}>
          {`${putOff(o) > 1 ? `${putOff(o)} questions wait` : 'A question waits'} for your answer later, ${o.paneId ? 'below the chat' : 'once it is started'}.`}
        </Text>
      )}
      <Blocked cards={s.blocked} ask={askAgent} askOff={!!o.headless?.pending} close={close} />
      {(o.todos?.length ?? 0) > 0 && (
        <Stack gap={4}>
          <Group justify="space-between">
            {head('To-do')}
            <Order />
          </Group>
          <Todos o={o} now={now} ask={ask} close={close} />
        </Stack>
      )}
    </Stack>
  );
}

/** Agents waiting on the user, under "Waiting on you", as rows. Nothing without any. */
function Blocked({
  cards,
  ask,
  askOff,
  close,
}: {
  cards: DashboardCard[];
  ask?: (c: DashboardCard) => void;
  askOff?: boolean;
  close?: (focus?: boolean) => void;
}) {
  if (!cards.length) return null;
  return (
    <Stack gap={0} className="-mx-3">
      <div className="px-3 pb-1">{head('Waiting on you')}</div>
      {cards.map((c) => (
        <AgentRow key={c.pane.paneId} card={c} ask={ask} askOff={askOff} close={close} />
      ))}
    </Stack>
  );
}

/** Desk `o`'s items: the ones to do now, in the order picked (Order), then Later (n), closed until tapped. Nothing
 *  without items. `ask`: each menu has Ask the orchestrator, off while its question is open (the composer is the
 *  question's then). */
export function Todos({
  o,
  now,
  ask,
  close,
}: {
  o: OrchestratorView;
  now: number;
  ask?: (it: TodoItem) => void;
  close?: (focus?: boolean) => void;
}) {
  const off = !!o.headless?.pending;
  const [open, setOpen] = useState(false);
  useActed(); // Later's count
  const newest = useStore(newestFirst);
  const { now: due, later } = splitTodos(o.todos ?? [], now, newest);
  if (!due.length && !later.length) return null;
  return (
    <Stack className="desk-todos" gap={0}>
      {due.map((it) => (
        <Todo key={it.id} desk={o.name} item={it} now={now} ask={ask && (() => ask(it))} off={off} close={close} />
      ))}
      {later.length > 0 && (
        <UnstyledButton
          className="self-start py-1 text-[12px] font-semibold text-(--color-text-dim) hover:text-(--color-text)"
          data-action="todo-later"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {`Later (${splitTodos(openTodos(o), now).later.length}) ${open ? '▾' : '›'}`}
        </UnstyledButton>
      )}
      {open &&
        later.map((it) => (
          <Todo key={it.id} desk={o.name} item={it} now={now} ask={ask && (() => ask(it))} off={off} close={close} />
        ))}
    </Stack>
  );
}

// What the user did to an item (Done, Dismiss, Snooze), by `<desk>/<id>`, until it is over: on its row with Undo for
// UNDO_WINDOW, then its request on its way (`sent`). Here, not in its row: one acted on in a drawer that then closes, or
// under a Desk no longer on show, still goes. An Undo (`setPending(key)`) clears its timer: nothing is sent.
interface Pending {
  action: TodoAction;
  sent: boolean;
  from: number | null;
  timer?: ReturnType<typeof setTimeout>;
}
const pending = new Map<string, Pending>();
let acted = 0; // changes so far: what useActed re-renders on
const listeners = new Set<() => void>();
function setPending(key: string, p?: Pending): void {
  if (p) pending.set(key, p);
  else {
    clearTimeout(pending.get(key)?.timer);
    pending.delete(key);
  }
  acted++;
  for (const l of listeners) l();
}
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const usePending = (key: string): Pending | undefined => useSyncExternalStore(subscribe, () => pending.get(key));
// A request is over once the State shows it, not at its answer, which may come first (the push does, unless the link is
// down) and would count the item again until the push; nor as its row goes (a drawer closed, another Desk on show, Later
// folded), which would too, and let it be acted on twice. A row drawn ends it as it draws the State showing it (`settle`
// with its item: a list held under a finger keeps its line until the finger lifts); with none drawn, the State does.
const drawn = new Map<string, number>(); // the rows drawn of each item
const stateItem = (key: string): TodoItem | undefined => {
  const at = key.lastIndexOf('/');
  return store.appState?.orchestrators
    .find((o) => o.name === key.slice(0, at))
    ?.todos?.find((t) => t.id === key.slice(at + 1));
};
/** Ends `key`'s sent request once `it`, the item as the State has it (or a row draws it), shows it: gone; a snooze's at its
 *  due, or put off from the due it was sent from (another due set since: it is the State's again). */
function settle(key: string, it: TodoItem | undefined): void {
  const p = pending.get(key);
  if (p?.sent && (!it || (p.action.kind === 'snooze' && (it.due === p.action.due || it.due !== p.from))))
    setPending(key);
}
const settleUndrawn = (key: string): void => {
  if (!drawn.has(key)) settle(key, stateItem(key));
};
subscribeState(() => {
  for (const key of [...pending.keys()]) settleUndrawn(key);
});
/** Re-renders at each item acted on, undone, failed or over: a component that counts items (needsYou, openTodos) calls it,
 *  so its count drops at the tap and comes back at an Undo or a failure. */
export const useActed = (): number => useSyncExternalStore(subscribe, () => acted);
/** Desk `o`'s items but those acted on (done, dismissed or snoozed: Undo still shows, or its request is on its way): what
 *  every count of them counts. Their rows stay in the list, each its line with Undo. */
export const openTodos = (o: OrchestratorView): TodoItem[] =>
  (o.todos ?? []).filter((it) => !pending.has(`${o.name}/${it.id}`));

const FAILED = { done: 'Could not tick it off', dismiss: 'Could not dismiss it', snooze: 'Could not snooze it' };

/** `action` on item `id` of Desk `desk`: its row says so with Undo, and its request goes once UNDO_WINDOW is over. Its
 *  row stays (sent) until the State shows it done (`settle`); a failure puts it back and says so; a 404 is one gone
 *  already (its orchestrator ticked it off). `from`: the due it was acted on at, as the user saw it. */
function act(desk: string, id: string, action: TodoAction, from: number | null): void {
  const key = `${desk}/${id}`;
  setPending(key, {
    action,
    from,
    sent: false,
    timer: setTimeout(() => {
      void send();
    }, UNDO_WINDOW),
  });
  async function send(): Promise<void> {
    const mine: Pending = { action, from, sent: true };
    setPending(key, mine);
    settleUndrawn(key); // a snooze to the due it has: no push will say so
    const r = todoRequest(desk, id, action);
    try {
      await (r.body ? apiPatch(r.path, r.body) : apiDelete(r.path));
      settleUndrawn(key); // the push came first
    } catch (err) {
      if ((err as { status?: number }).status === 404) {
        settleUndrawn(key);
        return;
      }
      if (pending.get(key) === mine) setPending(key); // not one acted on since (its own due's snooze was over at once)
      showToast(FAILED[action.kind], (err as Error).message);
    }
  }
}

// the menu's Snooze…: a clock
const SNOOZE_ICON = icon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </>,
);

const REVIEW_ICON = (
  <span className="w-4 text-center" aria-hidden="true">
    ±
  </span>
);
// the menu's Show in chat: a message with its lines
const SHOW = (
  <>
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    <path d="M7 8h10M7 12h6" />
  </>
);
// before its worker's name, which opens the worker (in herdr on a PC): a terminal's prompt, >_
const PROMPT = <path d="m4 17 6-6-6-6M12 19h8" />;
// before its link: a github.com one the GitHub mark (Octicons' mark-github, filled), any other a chain link
const GITHUB = (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
  </svg>
);
const LINK = (
  <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
);

// An item is one target, as an agent row is (shared/rows.tsx): a tap, a click or Enter/Space on it (not on ○, its worker,
// its link or its buttons, which are theirs) opens its menu under it. Escape closes just the menu: a drawer the item is
// in leaves an Escape from inside a menu to the menu. The menu stays in the item's DOM, so the drawer of Desks stays open
// over a Mark done. Ask's quote focuses the composer: the menu then doesn't put the focus back on the item (`leave`).
// Snooze… opens its choices right under it, in the menu, which stays open (RowAction's `panel`); a swipe's Snooze opens
// them under the item, in the list, not a modal. Done, Dismiss and Snooze turn it into a line that says so with Undo
// (`act`): the focus, gone with what was pressed, goes onto Undo, and from there back onto the item.
function Todo({
  desk,
  item,
  now,
  ask,
  off,
  close,
}: {
  desk: string;
  item: TodoItem;
  now: number;
  ask?: () => void;
  off: boolean;
  close?: (focus?: boolean) => void;
}) {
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
  useEffect(() => {
    settle(key, item);
  });
  useEffect(() => {
    drawn.set(key, (drawn.get(key) ?? 0) + 1);
    return () => {
      const n = drawn.get(key)! - 1;
      if (n) drawn.set(key, n);
      else {
        drawn.delete(key);
        settle(key, stateItem(key));
      }
    };
  }, [key]);
  const link = item.url ? linkLabel(item.url) : null;
  const github = !!link && new URL(item.url!).host === 'github.com'; // linkLabel's host test: a link it shows parses
  const review = item.url ? runningReview(store.appState, { desk, url: item.url }) : null;
  const due = item.due != null ? todoDue(item.due, now) : null;
  // on its topic's line, else on its worker's, link's and due's: a line of its own only where it has neither
  const added = item.createdAt > 0 && (
    <Text span fz={12} c="dimmed" data-added="">
      {`added ${chatTime(item.createdAt, now)}`}
    </Text>
  );
  // the post it came from, where the Desk's chat on show has it (transcript/conversation.ts's todoSource): its Show in chat
  const chat = useStore(() => (item.source ? deskChatItems(desk) : null));
  const from = useMemo(() => (chat && item.source ? todoSource(chat, item.source) : null), [chat, item.source]);
  // its topic's latest summary, where the Desk's chat on show has it (store.ts's deskTopics): its topic's title, after its slug
  const summary = useStore(() => {
    const t = item.topic ? deskTopics() : null;
    return (t?.desk === desk && t.list.find((x) => x.slug === item.topic)?.summary) || '';
  });
  const sheet = useRowSheet(row);
  // its sheet too, where Snooze…'s choices were picked (an action of the sheet's own closes it): back with Undo, it stays shut
  const take = (a: TodoAction): void => {
    setSnoozing(false);
    sheet.close(false);
    act(desk, item.id, a, item.due);
  };
  const sw = useRowTouch({ press: sheet.show, swipe: { face: row, done: () => take({ kind: 'done' }) } });
  const own = (e: SyntheticEvent): void => e.stopPropagation(); // a link's tap is the link's, not the menu's
  if (p) {
    return (
      <div
        data-todo-undo={item.id}
        data-kind={p.action.kind}
        className={`desk-todo -mx-2 flex min-h-11 items-center gap-2 border-b border-(--color-border) px-2 last:border-b-0 ${p.action.kind === 'done' ? 'bg-[color-mix(in_srgb,var(--color-done)_10%,transparent)]' : 'bg-(--color-surface-2)'}`}
      >
        <span
          className={`grid w-4 shrink-0 place-items-center ${p.action.kind === 'done' ? 'text-(--color-done)' : 'text-(--color-text-dim)'}`}
          aria-hidden="true"
        >
          {p.action.kind === 'done' ? <>&#10003;</> : p.action.kind === 'dismiss' ? <>&#10005;</> : SNOOZE_ICON}
        </span>
        <Text
          fz={13}
          c="dimmed"
          truncate
          className="min-w-0 flex-1"
          title={item.text}
        >{`${actionLabel(p.action)}: ${item.text}`}</Text>
        {p.sent ? (
          <Loader size={14} className="mx-3" />
        ) : (
          // a text button of the line's height; on a touch screen it takes taps over the row's whole height (44px, the
          // row's least) and to its edge, past what is drawn (its ::after, out of the box Mantine clips: Mantine's ::before
          // is its loading overlay, which takes no taps)
          <Button
            ref={undo}
            size="compact-xs"
            variant="subtle"
            fz={13}
            data-action="todo-undo"
            onClick={() => setPending(key)}
            className="shrink-0 touch:overflow-visible touch:after:absolute touch:after:-inset-x-2 touch:after:-inset-y-3"
          >
            Undo
          </Button>
        )}
      </div>
    );
  }
  // its menu's actions, which its sheet has too, in their parts
  const groups: RowAction[][] = [
    [
      {
        action: 'todo-done',
        icon: (
          <span className="w-4 text-center" aria-hidden="true">
            &#10003;
          </span>
        ),
        label: 'Mark done',
        run: () => take({ kind: 'done' }),
      },
      {
        action: 'todo-dismiss',
        icon: (
          <span className="w-4 text-center" aria-hidden="true">
            &#10005;
          </span>
        ),
        label: 'Dismiss',
        sub: 'Not needed: no follow-up',
        run: () => take({ kind: 'dismiss' }),
      },
    ],
    [
      {
        action: 'todo-snooze',
        icon: SNOOZE_ICON,
        label: 'Snooze…',
        sub: 'Remind me later',
        panel: (inMenu: boolean) => (
          <SnoozeChoices item={item} now={now} menu={inMenu} snooze={(due) => take({ kind: 'snooze', due })} />
        ),
      },
    ],
    review
      ? [
          {
            action: 'todo-review-open',
            icon: REVIEW_ICON,
            label: 'Open review',
            sub: 'The PR in crit, in a tab',
            run: () => {
              void openReview({ desk, url: item.url! });
            },
          },
          {
            action: 'todo-review-stop',
            icon: <span className="w-4" />,
            label: 'Stop review',
            sub: 'Ends it; nothing is sent',
            run: () => {
              void stopReview(review.id);
            },
          },
        ]
      : canReviewPR(store.appState, item.url)
        ? [
            {
              action: 'todo-review',
              icon: REVIEW_ICON,
              label: 'Review diff',
              sub: 'The PR in crit, in a tab',
              run: () => {
                void openReview({ desk, url: item.url! });
              },
            },
          ]
        : [],
    [
      ...(from
        ? [
            {
              action: 'todo-show',
              icon: icon(SHOW),
              label: 'Show in chat',
              sub: 'The post it came from',
              run: () => showTodoSource(desk, from, close),
            },
          ]
        : []),
      ...(ask
        ? [
            {
              action: 'todo-ask',
              icon: icon(BUBBLE),
              label: 'Ask the orchestrator',
              sub: off ? 'Answer its question first' : undefined,
              disabled: off,
              away: true,
              run: ask,
            },
          ]
        : []),
    ],
  ].filter((g) => g.length);
  // what a swipe left uncovers: its own colors, white on each (Snooze's blue darkened, for its words)
  const uncovered = 'flex-1 px-1 text-center text-[13px] font-semibold text-white';
  return (
    <>
      <Menu {...menu} width={312} middlewares={{ size: true }}>
        {/* a line under each but the list's last, so items of two or three lines don't run together; the vertical is the
          list's scroll, the horizontal the swipe's (touch-action) */}
        <div
          ref={sw.ref}
          {...sw.handlers}
          className="group/sw relative -mx-2 touch-pan-y touch-pinch-zoom overflow-hidden border-b border-(--color-border) last:border-b-0
        touch:select-none touch:[-webkit-touch-callout:none]"
        >
          <div
            className="absolute inset-0 hidden items-center gap-2 bg-[color-mix(in_srgb,var(--color-done)_25%,var(--color-surface))] px-4 text-[14px] font-semibold
          text-(--color-done) group-data-armed/sw:bg-(--color-done) group-data-armed/sw:text-white group-data-[swipe=right]/sw:flex"
            aria-hidden="true"
          >
            &#10003; Done
          </div>
          <div
            ref={sw.acts}
            data-todo-acts={item.id}
            className="absolute inset-y-0 right-0 hidden w-[min(13.5rem,calc(100%-1.5rem))] group-data-[swipe=left]/sw:flex"
          >
            <UnstyledButton
              data-action="swipe-snooze"
              className={`${uncovered} bg-[color-mix(in_srgb,var(--color-accent)_50%,var(--color-bg))]`}
              onClick={() => {
                sw.shut();
                setSnoozing(true);
              }}
            >
              Snooze
            </UnstyledButton>
            <UnstyledButton
              data-action="swipe-dismiss"
              className={`${uncovered} bg-(--color-idle)`}
              onClick={() => take({ kind: 'dismiss' })}
            >
              Dismiss
            </UnstyledButton>
            <UnstyledButton
              data-action="swipe-more"
              className={`${uncovered} bg-(--color-surface-2)`}
              onClick={() => {
                sw.shut();
                sheet.show();
              }}
            >
              More
            </UnstyledButton>
          </div>
          <Menu.Target>
            <div
              {...ROW_TARGET}
              ref={row}
              data-todo={item.id}
              className={`desk-todo relative flex min-h-11 items-center gap-2 px-2 py-1.5 group-data-[swipe]/sw:bg-(--color-surface) ${ROW_CLASS}`}
            >
              <UnstyledButton
                data-action="todo-check"
                aria-label="Mark done"
                title="Mark done"
                onClick={(e) => {
                  own(e);
                  take({ kind: 'done' });
                }}
                className="group/ck -my-1.5 -ml-1.5 -mr-1 grid h-11 w-8 shrink-0 place-items-center self-start mouse:hidden"
              >
                <span
                  className="grid size-[18px] place-items-center rounded-full border-[1.5px] border-(--color-text-dim) text-[11px] leading-none text-transparent group-hover/ck:border-(--color-done) group-hover/ck:text-(--color-done)"
                  aria-hidden="true"
                >
                  &#10003;
                </span>
              </UnstyledButton>
              <div className="relative min-w-0 flex-1">
                <Text fz={14} className="break-words">
                  {item.text}
                </Text>
                {item.note && (
                  <Text fz={12} c="dimmed" lineClamp={2} className="wrap-anywhere" title={item.note} data-todo-note="">
                    {item.note}
                  </Text>
                )}
                {/* its color and its name (slug), one line, cut short */}
                {item.topic && (
                  <Group gap={10} className="gap-y-0">
                    <Anchor
                      component="button"
                      fz={12}
                      className="flex max-w-full items-center gap-1.5 text-left"
                      data-todo-topic={item.topic}
                      title={`Show only #${item.topic}${summary ? ` — ${summary}` : ''}`}
                      onClick={(e) => {
                        own(e);
                        openTopic(desk, item.topic!, close);
                      }}
                    >
                      <TopicMark slug={item.topic} />
                      <span className="min-w-0 truncate">
                        <span className="text-(--color-accent)" aria-hidden="true">
                          {'# '}
                        </span>
                        {item.topic}
                      </span>
                    </Anchor>
                    {added}
                  </Group>
                )}
                {(item.agent || link || due || (added && !item.topic)) && (
                  <Group gap={10} className="gap-y-0 text-[12px]">
                    {item.agent && (
                      <Anchor
                        component="button"
                        fz={12}
                        className="inline-flex items-center gap-1"
                        data-agent={item.agent}
                        onClick={(e) => {
                          own(e);
                          openWorker(item.agent!, desk, null, close);
                        }}
                      >
                        {icon(PROMPT, 12)}
                        {item.agent}
                      </Anchor>
                    )}
                    {link && (
                      <Anchor
                        href={item.url!}
                        target="_blank"
                        rel="noopener noreferrer"
                        fz={12}
                        className="inline-flex items-center gap-1 wrap-anywhere"
                        data-link={link}
                        data-mark={github ? 'github' : 'link'}
                        onClick={own}
                      >
                        {github ? GITHUB : icon(LINK, 12)}
                        {`${link} ↗`}
                      </Anchor>
                    )}
                    {due && (
                      <Text
                        span
                        fz={12}
                        fw={due.past ? 600 : undefined}
                        c={due.past ? 'blocked' : 'dimmed'}
                        data-due={due.past ? 'past' : 'later'}
                      >
                        {due.past ? `due ${due.text}` : due.text}
                      </Text>
                    )}
                    {!item.topic && added}
                    {review && <ReviewMark />}
                  </Group>
                )}
                {/* an agent row's buttons (RowIcons), at its x: over the row's right end, on its first line, on what it hovers,
                  from the row's color: ⋯ is the row's own tap */}
                <RowIcons className="absolute top-0 -right-1 bg-[linear-gradient(to_right,transparent,var(--color-border)_12px)] pl-4">
                  <RowIcon
                    data-action="todo-row-done"
                    label="Mark done"
                    onClick={(e) => {
                      own(e);
                      take({ kind: 'done' });
                    }}
                  >
                    {icon(CHECK, 14)}
                  </RowIcon>
                  <RowIcon data-action="todo-more" label="More: snooze, dismiss…" title="Snooze, dismiss…">
                    {icon(DOTS, 14)}
                  </RowIcon>
                </RowIcons>
              </div>
            </div>
          </Menu.Target>
        </div>
        {/* the Menu's width: Snooze…'s choices', open or not, so Snooze… stays where it was tapped as they open under it; no
          wider or taller than the room it has (its size middleware): with them out, it scrolls */}
        <Menu.Dropdown data-todo-menu={item.id} className="overflow-y-auto">
          <RowMenuItems groups={groups} leave={leave} />
        </Menu.Dropdown>
      </Menu>
      {snoozing && (
        <Snooze
          item={item}
          now={now}
          close={() => setSnoozing(false)}
          snooze={(due) => take({ kind: 'snooze', due })}
        />
      )}
      {sheet.open && (
        <RowSheet
          title={item.text}
          note={item.note}
          label={`To-do: ${item.text}`}
          hook={{ 'data-todo-sheet': item.id }}
          groups={groups}
          close={sheet.close}
        />
      )}
    </>
  );
}

// A swipe's Snooze: its choices under the item, where the finger was, with ✕.
function Snooze({
  item,
  now,
  close,
  snooze,
}: {
  item: TodoItem;
  now: number;
  close: () => void;
  snooze: (due: number) => void;
}) {
  return (
    <div data-snooze-panel={item.id} className="-mx-2 border-b border-(--color-border) px-2 pb-2.5">
      <Group justify="space-between" wrap="nowrap">
        <Text fz={12} fw={600} c="dimmed">
          Snooze until
        </Text>
        <CloseButton aria-label="Cancel snooze" data-action="snooze-cancel" onClick={close} />
      </Group>
      <SnoozeChoices item={item} now={now} menu={false} snooze={snooze} />
    </div>
  );
}

// Snooze's choices, where Snooze was picked: in the item's menu (`menu`: Menu.Items, so the arrows go through them as
// through the rest), in its sheet, or under the item for a swipe's Snooze. Each preset shows the day and time it comes
// to (whenLabel: at 01:30 "tomorrow morning" alone says too little); Pick a date & time… opens a day and a time of day,
// 24-hour as the app writes it (a text field: the browser's own time field is 12-hour in some languages). The presets
// follow the minute's clock (`now`: useMinute's), so choices left open go on saying what each comes to.
function SnoozeChoices({
  item,
  now,
  menu,
  snooze,
}: {
  item: TodoItem;
  now: number;
  menu: boolean;
  snooze: (due: number) => void;
}) {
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
  const choice = (label: string, right: ReactNode, onClick: () => void, hook: Record<string, unknown>): ReactNode =>
    menu ? (
      <Menu.Item
        key={label}
        {...ROW_ITEM}
        closeMenuOnClick={false}
        leftSection={<span className="w-4" />}
        rightSection={right}
        onClick={onClick}
        {...hook}
      >
        {label}
      </Menu.Item>
    ) : (
      <Button
        key={label}
        variant="default"
        fullWidth
        justify="space-between"
        fw={500}
        onClick={onClick}
        {...hook}
        classNames={{
          root: 'h-auto min-h-11 py-1.5',
          inner: 'flex-wrap gap-x-2.5',
          label: 'overflow-visible',
          section: 'ms-0',
        }}
        rightSection={right}
      >
        {label}
      </Button>
    );
  return (
    <div data-snooze={item.id} className={menu ? 'border-l-2 border-(--color-border) ms-4' : 'flex flex-col gap-1.5'}>
      {choices.map((c) =>
        choice(
          c.label,
          <Text span fz={13} c="dimmed">
            {whenLabel(c.at)}
          </Text>,
          () => at(pick(c)),
          { 'data-snooze-at': c.at },
        ),
      )}
      {choice('Pick a date & time…', panelMark(own), () => setOwn(!own), {
        'data-action': 'snooze-own',
        'aria-expanded': own,
      })}
      {own && (
        // the arrows in a field are the field's (a day's parts), not the menu's
        <form
          data-snooze-form=""
          className={`flex flex-wrap justify-end gap-1.5 ${menu ? 'px-3 py-1.5' : ''}`}
          onSubmit={(e) => {
            e.preventDefault();
            at(dayAt(day.current!.value, time.current!.value));
          }}
          onKeyDown={(e) => {
            if (e.target instanceof HTMLInputElement && (e.key === 'ArrowUp' || e.key === 'ArrowDown'))
              e.stopPropagation();
          }}
        >
          <TextInput
            type="date"
            ref={day}
            className="min-w-36 flex-1"
            aria-label="Snooze until: the day"
            data-snooze-day=""
            defaultValue={morning.slice(0, 10)}
            min={localInput(now).slice(0, 10)}
          />
          <TextInput
            ref={time}
            className="w-20"
            aria-label="Snooze until: the time, 24-hour"
            data-snooze-time=""
            inputMode="numeric"
            placeholder="18:30"
            defaultValue={morning.slice(11)}
          />
          <Button type="submit" data-action="snooze-at">
            Snooze
          </Button>
        </form>
      )}
      {error && (
        <Text fz={12} c="red" mt={6} px={menu ? 12 : 0} data-snooze-error="">
          {error}
        </Text>
      )}
    </div>
  );
}
