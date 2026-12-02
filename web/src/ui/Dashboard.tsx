/**
 * ui/Dashboard.tsx — an agent as the app lists it, wherever it does (a Desk's column: in the PC sidebar or a phone's
 * drawer of Desks, and its Other): AgentRow and its menu, the pieces of its lines (cardTitle, cardLocation, CardWhere, the chips), what a row that is
 * one target for its menu shares with a to-do item's (useRowMenu, ROW_TARGET, ROW_CLASS, ROW_ITEM, RowMenuItems),
 * the agents a Desk lists (agentCards) and the State such a list draws while a finger is down (useHeldState); and the
 * topbar's ⚙ and icon button. (The agents list it was named for is gone: each Desk lists its own.)
 */
import { ActionIcon, Badge, Button, Loader, Menu, NavLink, Text, UnstyledButton } from '@mantine/core';
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ComponentPropsWithRef, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref, type TouchEvent } from 'react';
import { apiDelete } from '../api.ts';
import { answer, rowOptions, usePrompt, type RowPrompt } from '../blocked-prompts.ts';
import { dashboardCards, modelLabel, shownStatus, type DashboardCard } from '../dashboard-group.ts';
import { draftKey, setQuote } from '../drafts.ts';
import { focusInHerdr, openSettings, showAgent } from '../nav.ts';
import { showToast } from '../notify.ts';
import { closeThread, openThread, store, subscribe, threadKey } from '../store.ts';
import { useWide } from '../theme.ts';
import { agentQuote } from '../transcript.ts';
import type { AppState, OrchestratorView } from '../types.ts';
import { canReview, openReview, ReviewMark, runningReview, stopReview } from './Review.tsx';
import { focusLost, panelMark, RowSheet, usePanel, useRowSheet, useRowTouch, type RowAction } from './RowTouch.tsx';
import { StatusBadge } from './Status.tsx';

/** A card's tab: its name (the agent kind if a tab somehow has no label), with a per-tab index for
 *  split-pane agents. */
function tabTitle({ pane, tabLabel, tabAgentIndex, tabAgentCount }: DashboardCard): string {
  const base = tabLabel || pane.agent?.name || pane.agent?.displayName || 'agent';
  return tabAgentCount > 1 ? `${base} #${tabAgentIndex}` : base;
}

/** A card's label, its first line: herdr's name for the agent (the one `[yoicks]` notices use), else
 *  its tab (an agent the user runs directly has no name). Its purpose, when its orchestrator gave one,
 *  is the line under it. */
export function cardTitle(card: DashboardCard): string {
  return card.pane.agent?.herdrName || tabTitle(card);
}

/** Where a card's agent runs, as far as its name doesn't say: the workspace (or `where`) › the tab. */
export function cardLocation(card: DashboardCard, where = card.workspaceLabel): string {
  const tab = tabTitle(card);
  return tab === cardTitle(card) ? where : `${where} › ${tab}`;
}

/** The directory a card's agent was launched in, in full; null where herdr gave none. */
export const cardDir = ({ pane }: DashboardCard): string | null => pane.launchCwd || pane.cwd;

/** The start of a card's (or an agent row's) dim last line: the location, then the branch; short of room,
 *  the location is cut short faster (the branch says more). On hover each in full, the location with its directory's
 *  whole path in the workspace's place. */
export function CardWhere({ card }: { card: DashboardCard }) {
  return (
    <span className="flex min-w-0">
      <span className="card-location min-w-0 shrink-[4] truncate" title={cardLocation(card, cardDir(card) ?? undefined)}>{cardLocation(card)}</span>
      {card.branch ? <span className="card-branch min-w-0 truncate before:px-1 before:content-['·']" title={card.branch}>{card.branch}</span> : null}
    </span>
  );
}

/** A card's (or a row's) chip of the agent's kind: the stable one, raw pane.agent's `name` (e.g. "claude"/"codex"), over
 *  displayName, which can be a richer label. */
const agentKind = ({ pane }: DashboardCard): string => pane.agent?.name || pane.agent?.displayName || 'agent';

/** The agents a list or a Desk shows, most recent status change first: for an orchestrator (`scope`)
 *  only its account's agents. */
export function agentCards(state: AppState | null, scope?: OrchestratorView): DashboardCard[] {
  return dashboardCards(state?.workspaces ?? [], scope?.agents ?? null, state?.purposes, state?.models);
}

/** An orchestrator's name: its configured label, else its name. */
export function orchestratorLabel(o: OrchestratorView | undefined): string {
  return o?.label || o?.name || 'Desk';
}

export function relativeTime(ms: number): string {
  if (!ms) return '';
  const diff = Date.now() - ms;
  if (diff < 5_000) return 'just now';
  if (diff < 60_000) return `${Math.floor(diff / 1_000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  return `${Math.floor(diff / 3_600_000)}h ago`;
}

/**
 * The State a list of agents draws (a Desk's column, the rail of Desks) and the touch handlers for its scroll
 * container. While a finger is down the list doesn't change at all (a rewrite mid-drag can cancel the
 * scroll); the latest State shows on the macrotask after the last finger lifts, so a still tap's
 * click lands first, on the card it pressed.
 */
export function useHeldState(): [AppState | null, Pick<HTMLAttributes<HTMLElement>, 'onTouchStart' | 'onTouchEnd' | 'onTouchCancel'>] {
  const [state, setState] = useState(store.appState);
  const touching = useRef(false);
  useEffect(() => {
    const apply = (): void => { if (!touching.current) setState(store.appState); };
    apply();
    return subscribe(apply);
  }, []);
  const lift = (e: TouchEvent): void => {
    if (e.touches.length > 0) return; // other fingers still down
    touching.current = false;
    setTimeout(() => { if (!touching.current) setState(store.appState); }, 0);
  };
  return [state, { onTouchStart: () => { touching.current = true; }, onTouchEnd: lift, onTouchCancel: lift }];
}

/** An agent in a Desk's column (ui/DeskPanel.tsx: the PC's sidebar, a phone's drawer of Desks: under Waiting on you, its
 *  agents and Other): the name, then at the line's right end how long ago its status changed and the status;
 *  under it its purpose (two lines at most, all of it on hover), then one dim line: the location and branch (cut short
 *  first), the kind (its model, when known), as a card's. At rest no button. With a mouse (app.css's `mouse`) its actions
 *  show while it is hovered, focused from the keyboard (Tab then goes on to them) or its menu open, in the place of the time
 *  and the status, at the row's right end as a to-do item's ✓ and ⋯ (Todos.tsx; both RowIcons): on a running Desk's rows Ask the
 *  orchestrator (`ask`), on a PC Open in herdr (↗), then ⋯, its menu; each as tall as the line, so the row's height stays,
 *  and the name as it was (the two share one place, as wide as the wider: `RowActions`). The row is one
 *  target, as a to-do item is: a click, a tap or Enter/Space anywhere on it opens its menu: on a PC Open in herdr (herdr's
 *  pane.focus: the PC's herdr switches to it) first, then Show here, its drawer in this app (the PC's terminal may be out of
 *  sight, or another machine's), on a phone Open, the drawer; on a running Desk's rows Ask the orchestrator (`ask`: its
 *  quote into the Desk's composer, where the focus then stays: `leave`; off while its question is open, `askOff`); Review diff
 *  where crit can (ui/Review.tsx: its checkout in crit, in a tab of its own), or while it runs (ReviewMark on the row) Open
 *  review and Stop review; and Stop agent…, apart, the only way to stop it: the row turns into its confirm (`StopConfirm`:
 *  what stopping it cuts off, Stop and Keep), and only Stop sends `DELETE /api/panes/:id` (herdr's pane.close). On a touch
 *  screen (RowTouch.tsx's useRowTouch) a long press opens the same actions in a sheet from the bottom (RowSheet), and a swipe
 *  left uncovers Ask (a running Desk's) and More (that sheet).
 *  Blocked, it shows what it waits on in place of the dim line, always, as its screen has it (blocked-prompts.ts: a menu
 *  with its question, else the row as it is): the question and its first two answers, a tap each (its digit, pressed into
 *  that prompt alone), and ⋯, its menu, which has the other answers and Type an answer… (its drawer) first; once one is
 *  tapped, "You answered …" until the State moves it.
 *  On a PC, a row of the Desk on show while its chat runs beside it (`thread`: that Desk) has the agent's thread (ui/Thread.tsx,
 *  its latest: store.ts's threadKey) first in its actions and its menu, Thread, Close thread while it is open (the row
 *  marked meanwhile). */
export function AgentRow({ card, ask, askOff = false, thread }: { card: DashboardCard; ask?: (card: DashboardCard) => void; askOff?: boolean; thread?: string }) {
  const { pane, purpose } = card;
  const { paneId } = pane;
  const rel = relativeTime(pane.agent!.sinceUnixMs);
  const wide = useWide();
  const [menu, leave] = useRowMenu();
  const review = runningReview(store.appState, { paneId });
  const row = useRef<HTMLDivElement>(null);
  const sheet = useRowSheet(row);
  const sw = useRowTouch({ press: sheet.show, swipe: { face: row } });
  const [stopping, setStopping] = useState<'ask' | 'sent'>(); // its confirm on show, then its request on its way
  const status = shownStatus(pane, store.seenDone) || 'unknown';
  const asks = usePrompt(paneId, status === 'blocked');
  const named = pane.agent?.herdrName;
  const tkey = useSyncExternalStore(subscribe, () => (thread && named ? threadKey(thread, named) ?? named : null));
  const threadOpen = useSyncExternalStore(subscribe, () => !!tkey && store.thread?.key === tkey && store.thread.desk === thread);
  const toggleThread = tkey ? (): void => (threadOpen ? closeThread() : openThread(thread!, tkey)) : undefined;
  // the focus, gone with what was picked (Stop agent…, Keep), onto the confirm's Keep and from there back onto the row
  const was = useRef(stopping);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (was.current !== stopping && focusLost()) (stopping ? keep : row).current?.focus({ preventScroll: true });
    was.current = stopping;
  }, [stopping]);
  if (stopping) {
    return <StopConfirm name={cardTitle(card)} paneId={paneId} status={status} sent={stopping === 'sent'} keepRef={keep}
      back={() => setStopping(undefined)} send={() => setStopping('sent')} />;
  }
  // its menu's actions, which its sheet has too: first the answers not on the row, then Stop, apart
  const groups: RowAction[][] = [...(asks && !asks.answered ? [moreAnswers(paneId, asks)] : []), [
    ...(toggleThread ? [{ action: 'thread', label: threadOpen ? 'Close thread' : 'Thread', run: toggleThread }] : []),
    ...(wide ? [{ action: 'herdr', label: 'Open in herdr', run: () => focusInHerdr(paneId) }] : []),
    { action: 'show', label: wide ? 'Show here' : 'Open', run: () => showAgent(paneId) },
    ...(review ? [{ action: 'review-open', label: 'Open review', run: () => { void openReview({ paneId }); } },
      { action: 'review-stop', label: 'Stop review', run: () => { void stopReview(review.id); } }]
      : canReview(store.appState, paneId) ? [{ action: 'review', label: 'Review diff', run: () => { void openReview({ paneId }); } }] : []),
    ...(ask ? [{ action: 'ask', label: 'Ask the orchestrator', sub: askOff ? 'Answer its question first' : undefined, disabled: askOff, away: true, run: () => ask(card) }] : []),
  ], [{ action: 'stop', label: 'Stop agent…', sub: status === 'working' || status === 'blocked' ? 'Interrupts its turn' : undefined, color: 'var(--color-blocked)', away: true, run: () => setStopping('ask') }]];
  const own = (run: () => void) => (e: MouseEvent): void => { e.stopPropagation(); run(); }; // its own click, not the row's (its menu)
  // what a swipe left uncovers: its own colors, white on each (Ask's blue darkened, for its words)
  const uncovered = 'w-18 text-center text-[13px] font-semibold text-white disabled:opacity-50';
  return (<>
    <Menu {...menu}>
      {/* the vertical is the list's scroll, the horizontal the swipe's (touch-action) */}
      <div ref={sw.ref} {...sw.handlers} className="group/sw relative touch-pan-y touch-pinch-zoom overflow-hidden rounded-lg">
        <div ref={sw.acts} data-agent-acts={paneId} className="absolute inset-y-0 right-0 hidden group-data-[swipe=left]/sw:flex">
          {ask && <UnstyledButton data-action="swipe-ask" disabled={askOff} className={`${uncovered} bg-[color-mix(in_srgb,var(--color-accent)_50%,var(--color-bg))]`}
            onClick={() => { sw.shut(); ask(card); }}>Ask</UnstyledButton>}
          <UnstyledButton data-action="swipe-more" className={`${uncovered} bg-(--color-surface-2)`} onClick={() => { sw.shut(); sheet.show(); }}>More</UnstyledButton>
        </div>
        <Menu.Target>
          <NavLink component="div" {...ROW_TARGET} ref={row}
            className={`agent-row rounded-lg touch:[-webkit-touch-callout:none] group-data-[swipe]/sw:bg-(--color-surface) ${threadOpen ? 'shadow-[inset_3px_0_0_var(--color-accent)]' : ''} ${ROW_CLASS}`}
            data-pane-id={paneId} data-agent-menu={paneId} data-thread-open={threadOpen || undefined} noWrap
            // its actions stand a little past the body's right end, where a to-do item's do: not clipped there
            classNames={{ body: 'min-w-0 overflow-visible' }}
            label={<span className="flex items-center gap-2"><span className="min-w-0 truncate">{cardTitle(card)}</span><span className="ml-auto" />
              <RowActions>
                <span className="flex items-center gap-2">{rel ? <span className="text-[12px] text-(--color-text-dim)">{rel}</span> : null}<StatusBadge status={status} small /></span>
                <>
                  {toggleThread && <RowIcon data-action="agent-thread" label={threadOpen ? 'Close its thread' : 'Its thread'} onClick={own(toggleThread)}>{icon(PANEL, 14)}</RowIcon>}
                  {ask && <RowIcon data-action="agent-ask" label="Ask the orchestrator" title={askOff ? 'Ask the orchestrator: answer its question first' : undefined}
                    disabled={askOff} onClick={own(() => ask(card))}>{icon(BUBBLE, 14)}</RowIcon>}
                  {wide && <RowIcon data-action="agent-herdr" label="Open in herdr" onClick={own(() => focusInHerdr(paneId))}>{icon(OUT, 14)}</RowIcon>}
                  {/* the row's own click: its menu */}
                  <RowIcon data-action="agent-more" label="More: open, stop…" title="Open, stop…">{icon(DOTS, 14)}</RowIcon>
                </>
              </RowActions>
            </span>}
            // spans (a row holds no <p>), each a line of its own; the purpose wraps, under the row's noWrap
            description={<>{purpose ? <Text span className="card-purpose my-0.5 whitespace-normal text-(--color-text)" fz={13} lh={1.3} lineClamp={2} title={purpose}>{purpose}</Text> : null}
              {asks ? (
                // what it waits on, in place of where it runs: its question and the answers a tap gives (a press each, not the row's click)
                <PromptBox paneId={paneId} asks={asks} className="mt-1" hook={{ 'data-row-prompt': paneId }}
                  // the row's own menu (its click): the other answers, Type an answer…
                  more={<Button size="compact-sm" variant="default" className="touch:h-9" data-action="answer-more" aria-label="More answers">&#8943;</Button>}>
                  {review && <ReviewMark />}
                </PromptBox>
              ) : (
                <span className="flex min-w-0 items-center gap-2"><CardWhere card={card} />
                  <Tag title={card.model ?? undefined}>{card.model ? modelLabel(card.model) : agentKind(card)}</Tag>{review && <ReviewMark />}</span>
              )}</>} />
        </Menu.Target>
      </div>
      <Menu.Dropdown data-agent-more={paneId}><RowMenuItems groups={groups} leave={leave} /></Menu.Dropdown>
    </Menu>
    {sheet.open && <RowSheet title={`${cardTitle(card)} · ${status}`} label={`Agent: ${cardTitle(card)}`} hook={{ 'data-agent-sheet': paneId }} groups={groups} close={sheet.close} />}
  </>);
}

/** A row's first line's end (an agent row's): `children`' first, what it says at rest (the time and the status), and in
 *  the same place, with a mouse, its second, its actions, while the row is hovered, focused from the keyboard or its menu
 *  open; that place as wide as the wider of the two, so the name never moves for them nor runs under them. The actions'
 *  right end is a to-do item's (Todos.tsx: 4px into the row's padding), and they are as tall as the line. */
function RowActions({ children: [rest, actions] }: { children: [ReactNode, ReactNode] }) {
  return (
    <span className="grid shrink-0 items-center justify-items-end">
      <span className="col-start-1 row-start-1 mouse:group-hover:invisible mouse:group-focus-visible:invisible mouse:group-has-focus-visible:invisible mouse:group-data-expanded:invisible">{rest}</span>
      <RowIcons className="col-start-1 row-start-1 -mr-1">{actions}</RowIcons>
    </span>
  );
}

/** A row's actions (RowIcon each) at its first line's right end, an agent row's (RowActions) and a to-do item's (Todos.tsx)
 *  alike: with a mouse only, shown while the row (`group`) is hovered, focused from the keyboard or its menu open; as tall
 *  as a line of 14px text, so the row's height stays. `className` places it in its row. */
export function RowIcons({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span className={`hidden h-[1lh] items-center gap-1 text-[14px] mouse:flex mouse:invisible mouse:group-hover:visible mouse:group-focus-visible:visible
      mouse:group-has-focus-visible:visible mouse:group-data-expanded:visible ${className}`}>{children}</span>
  );
}

/** One of a row's actions on its first line (RowIcons): an icon as tall as the line. A mouse's only, so no touch area. */
export function RowIcon({ label, title = label, children, ...rest }: { label: string; title?: string; children: ReactNode; disabled?: boolean; onClick?: (e: MouseEvent) => void; 'data-action': string }) {
  return <ActionIcon variant="default" className="aspect-square h-full min-h-0 w-auto min-w-0" aria-label={label} title={title} {...rest}>{children}</ActionIcon>;
}

/** What stopping an agent of status `status` cuts off (its row's confirm). */
const STOP_SAYS: Record<string, string> = {
  done: 'Its turn has ended: its pane closes.',
  idle: 'Its turn has ended: its pane closes.',
  working: 'It is working: its turn is cut off and its pane closes.',
  blocked: 'It is waiting on you: its turn is cut off and its pane closes.',
};

/** An agent's row, once Stop agent… was picked in its menu or sheet: "Stop <name>?", what that cuts off (a working one's
 *  turn, said so), Stop, which sends `DELETE /api/panes/:id` (herdr's pane.close; its line then stays, a spinner in place of
 *  the buttons, until the State push drops the pane; a failure puts the row back and says so), and Keep (Escape too), which
 *  puts the row back, nothing sent. The two are as tall as a line; on a touch screen each takes taps on 44px, past what is
 *  drawn (its ::after, out of the box Mantine clips), as a to-do item's Undo. */
function StopConfirm({ name, paneId, status, sent, keepRef, back, send }:
  { name: string; paneId: string; status: string; sent: boolean; keepRef: Ref<HTMLButtonElement>; back: () => void; send: () => void }) {
  const stop = async (): Promise<void> => {
    send();
    try {
      await apiDelete(`/api/panes/${encodeURIComponent(paneId)}`);
    } catch (err) {
      back();
      showToast('Stop failed', (err as Error).message);
    }
  };
  const touch = 'touch:overflow-visible touch:after:absolute touch:after:-inset-x-1 touch:after:-inset-y-[9px]';
  return (
    <div data-agent-stop={paneId} data-own-escape="" role="group" aria-label={`Stop ${name}?`} className="rounded-lg border-l-3 border-(--color-blocked) bg-(--color-blocked)/8 px-3 py-2"
      onKeyDown={(e) => { if (e.key === 'Escape' && !sent) { e.stopPropagation(); back(); } }}>
      <Text fz={14}>Stop <b>{name}</b>?</Text>
      <Text fz={13} lh={1.35} c="dimmed">{STOP_SAYS[status] ?? 'Its pane closes, and the agent in it with it.'}</Text>
      <span className="mt-2 flex min-h-[26px] items-center gap-2">
        {sent ? <Loader size={14} /> : <>
          <Button size="compact-sm" color="blocked" className={touch} data-action="stop-confirm" onClick={() => { void stop(); }}>Stop</Button>
          <Button ref={keepRef} size="compact-sm" variant="default" className={touch} data-action="stop-keep" onClick={back}>Keep</Button>
        </>}
      </span>
    </div>
  );
}

/** A small line icon (24 by 24, drawn as `size` px): a row's actions, a menu's items. */
export const icon = (paths: ReactNode, size = 16): ReactNode => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths}</svg>
);
/** Ask the orchestrator: a speech bubble, as ChatLog.tsx's REPLY_ICON. */
export const BUBBLE = <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />;
// Open in herdr: out, up and to the right
const OUT = <path d="M7 17 17 7M8 7h9v9" />;
// its thread: a pane at the right
const PANEL = <><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M15 3v18" /></>;
/** Mark done: a check. */
export const CHECK = <path d="M20 6 9 17l-5-5" />;
/** More: three dots. */
export const DOTS = <g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></g>;

/** A row's menu items (`groups`, a divider between each part: RowTouch.tsx's RowAction, as its sheet has them), 44px tall
 *  (ROW_ITEM); `leave` first for one that takes the focus away (useRowMenu's). One with a panel opens it right under itself,
 *  the menu staying open (usePanel). */
export function RowMenuItems({ groups, leave }: { groups: RowAction[][]; leave: () => void }) {
  const [out, pick] = usePanel();
  return groups.map((g, i) => (
    <Fragment key={g[0].action}>
      {i > 0 && <Menu.Divider />}
      {g.map((a) => (
        <Fragment key={a.action}>
          <Menu.Item {...ROW_ITEM} leftSection={a.icon} color={a.color} data-action={a.action} disabled={a.disabled}
            closeMenuOnClick={a.panel ? false : undefined} aria-expanded={a.panel ? out === a.action : undefined}
            rightSection={a.panel && panelMark(out === a.action)} onClick={() => pick(a, () => { if (a.away) leave(); })}>
            {a.label}
            {a.sub && <Text fz={12} c="dimmed">{a.sub}</Text>}
          </Menu.Item>
          {out === a.action && a.panel!(true)}
        </Fragment>
      ))}
    </Fragment>
  ));
}

/** What blocked agent `paneId` waits on (blocked-prompts.ts's `asks`), as its row and the Desk's chat (ChatLog.tsx's
 *  WorkerAsks) show it: its question and its first two answers (rowOptions), a tap each (its digit, pressed into that prompt
 *  alone; not a row's click), then `more`, the way to the rest (a row's own menu, the chat's ⋯: moreAnswers); once one is
 *  tapped, "You answered …". `children` after them (a row's review mark); `hook` its data-* attribute. */
export function PromptBox({ paneId, asks, more, className = '', hook, children, ref }:
  { paneId: string; asks: RowPrompt; more: ReactNode; className?: string; hook: Record<`data-${string}`, string>; children?: ReactNode; ref?: Ref<HTMLSpanElement> }) {
  const [now] = rowOptions(asks.options);
  return (
    <span ref={ref} className={`flex flex-col gap-1.5 rounded-r-lg border-l-3 border-(--color-blocked) bg-(--color-blocked)/8 px-2 py-1.5 whitespace-normal ${className}`} {...hook}>
      <Text span fz={13} lh={1.35} c="var(--color-text)" lineClamp={3} title={asks.question}>{asks.question}</Text>
      <span className="flex flex-wrap items-center gap-1.5">
        {asks.answered ? <Text span fz={12} c="accent" lineClamp={2} data-answered="">{`You answered ${asks.answered}`}</Text> : <>
          {now.map((o) => (
            <Button key={`${asks.id}\n${o.send}`} size="compact-sm" variant="default" className="max-w-full border-(--color-blocked)/70 touch:h-9" data-answer={o.send}
              title={o.description || undefined} onClick={(e) => { e.stopPropagation(); void answer(paneId, asks, o); }}>{`${o.send} ${o.label}`}</Button>
          ))}
          {more}
        </>}
        {children}
      </span>
    </span>
  );
}

/** The answers of `asks` not on its card (rowOptions' rest: one that allows for good only here), then Type an answer…,
 *  its drawer: first in its row's menu and sheet, all of the chat card's ⋯. */
export const moreAnswers = (paneId: string, asks: RowPrompt): RowAction[] => [
  ...rowOptions(asks.options)[1].map((o) => ({ action: `answer-${o.send}`, label: `${o.send}. ${o.label}`, run: () => { void answer(paneId, asks, o); } })),
  { action: 'type', label: 'Type an answer…', run: () => showAgent(paneId) }];

/** A row that is one target for its menu: an agent row, a to-do item (Todos.tsx). Its Menu (`useRowMenu`'s props) opens under
 *  it, at its end, and stays in the row's DOM (not a portal; fixed, so no scroll box clips it), so a drawer or popover the row sits in
 *  doesn't take a tap in the menu for one outside, and stays open over what the menu does. Closing, it puts the focus back on
 *  the row (Mantine's), but not after `leave()`: an item that takes the focus elsewhere (Ask the orchestrator: into the
 *  composer) calls it first, or Mantine would move it back to the row 10 ms on, and a phone's keyboard would close. */
const ROW_MENU = { position: 'bottom-end', withinPortal: false, floatingStrategy: 'fixed', radius: 'md' } as const;
export function useRowMenu() {
  const [back, setBack] = useState(true);
  return [{ ...ROW_MENU, returnFocus: back, onOpen: () => setBack(true) }, () => setBack(false)] as const;
}
/** The row itself (`ROW_TARGET`, `ROW_CLASS`): a button to assistive tech, focusable, Enter or Space opening the menu as a
 *  click does (a key in a link or a button inside it is that one's), the pointer over it, the row highlighted while hovered,
 *  pressed or its menu open. */
export const ROW_TARGET = {
  role: 'button',
  tabIndex: 0,
  onKeyDown: (e: KeyboardEvent<HTMLElement>): void => {
    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.currentTarget.click(); }
  },
} as const;
export const ROW_CLASS = 'group cursor-pointer hover:bg-(--color-border) active:bg-(--color-border) data-expanded:bg-(--color-border) ' +
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--color-accent)';
/** Its menu's items: 44px tall, the touch minimum. */
export const ROW_ITEM = { className: 'min-h-11', fz: 'md' } as const;

/** Desk `desk`'s composer now quotes agent `card` (its name, purpose, pane id and status), to ask its orchestrator about
 *  it: an agent row's Ask the orchestrator, as a to-do item's (Todos.tsx). */
export function askAbout(desk: string, card: DashboardCard): void {
  const { pane, purpose } = card;
  setQuote(draftKey('', desk), agentQuote({ name: cardTitle(card), purpose, paneId: pane.paneId, status: shownStatus(pane, store.seenDone) || 'unknown' }));
}

// a card's small label: the agent kind (its model, when known: Claude Code's id on hover)
const Tag = ({ title, children }: { title?: string; children: string }) => (
  <Badge size="sm" radius="xl" bg="dark.6" c="dimmed" fw={600} tt="none" className="shrink-0" title={title}>{children}</Badge>
);

/** ⚙, Settings: at the rail's bottom (`rail`: the PC's sidebar, a phone's drawer of Desks); a topbar's on a phone where
 *  there is no rail (the screen with no Desk), none in a PC's. The PC rail's is in reach under an agent's drawer: Settings
 *  then takes the drawer's place (nav.ts's go), as any overlay over one. */
export function SettingsButton({ rail = false }: { rail?: boolean }) {
  const wide = useWide();
  return rail || !wide ? <TopbarIcon id="btn-settings" label="Settings" onClick={() => openSettings()}>&#9881;</TopbarIcon> : null;
}

/** A topbar's (or a drawer's) icon button: 44px, dim, the text's color under the
 *  pointer. A button's props pass on (a menu's target gets its handlers and ref). */
export function TopbarIcon({ label, children, ...rest }: { label: string; children: string; 'data-action'?: string } & Omit<ComponentPropsWithRef<'button'>, 'children'>) {
  return <ActionIcon variant="subtle" color="gray" size="xl" fz={20} className="text-(--color-text-dim) hover:text-(--color-text)" aria-label={label} {...rest}>{children}</ActionIcon>;
}
