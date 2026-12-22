/**
 * desk/AgentRow.tsx — an agent's row wherever the app lists agents (a Desk's column, its Other) and the pieces of its
 * lines; the agents a Desk lists (agentCards) and the State a list draws while a finger is down (useHeldState); the
 * topbar's ⚙ and icon button. What its row shares with a to-do item's is shared/rows.tsx's.
 */
import { ActionIcon, Badge, Button, Loader, Menu, NavLink, Text, UnstyledButton } from '@mantine/core';
import {
  type ComponentPropsWithRef,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type TouchEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { answerAgent, focusInHerdr, openSettings, showAgent } from '../app/nav.ts';
import { isQuestion, type RowPrompt, usePrompt } from '../questions/blocked-prompts.ts';
import { useQuestion } from '../questions/questions.ts';
import { canReview, openReview, ReviewMark, runningReview, stopReview } from '../review/Review.tsx';
import { apiDelete } from '../shared/api.ts';
import { type DashboardCard, dashboardCards, modelLabel, shownStatus } from '../shared/dashboard-group.ts';
import { draftKey, setQuote } from '../shared/drafts.ts';
import { showToast } from '../shared/notify.ts';
import { focusLost, type RowAction, RowSheet, useRowSheet, useRowTouch } from '../shared/RowTouch.tsx';
import {
  BUBBLE,
  DOTS,
  icon,
  ROW_CLASS,
  ROW_TARGET,
  RowIcon,
  RowIcons,
  RowMenuItems,
  useRowMenu,
} from '../shared/rows.tsx';
import { StatusBadge } from '../shared/Status.tsx';
import { store, subscribe } from '../shared/store.ts';
import { useWide } from '../theme.ts';
import { agentQuote } from '../transcript/quotes.ts';
import type { AppState, OrchestratorView, QuestionResponse } from '../types.ts';

/** A card's tab: its name (the agent kind if a tab somehow has no label), with a per-tab index for
 *  split-pane agents. */
function tabTitle({ pane, tabLabel, tabAgentIndex, tabAgentCount }: DashboardCard): string {
  const base = tabLabel || pane.agent?.name || pane.agent?.displayName || 'agent';
  return tabAgentCount > 1 ? `${base} #${tabAgentIndex}` : base;
}

/** A card's first line: herdr's name for the agent (the one `[yoicks]` notices use), else its tab (an agent the
 *  user runs directly has no name). */
function cardTitle(card: DashboardCard): string {
  return card.pane.agent?.herdrName || tabTitle(card);
}

/** Where a card's agent runs, as far as its name doesn't say: the workspace (or `where`) › the tab. */
function cardLocation(card: DashboardCard, where = card.workspaceLabel): string {
  const tab = tabTitle(card);
  return tab === cardTitle(card) ? where : `${where} › ${tab}`;
}

/** The directory a card's agent was launched in, in full; null where herdr gave none. */
const cardDir = ({ pane }: DashboardCard): string | null => pane.launchCwd || pane.cwd;

/** The start of a row's dim last line: the location, then the branch. Short of room the location is cut faster (the
 *  branch says more), but never under 2em, so there is something to hover; one of 4 characters or fewer (about 2em) is
 *  never cut. Narrower than that floor (a long badge beside it), the line is clipped at its end rather than run under
 *  the badge. On hover each in full, the location with its directory's whole path. */
function CardWhere({ card }: { card: DashboardCard }) {
  const where = cardLocation(card);
  // ponytail: "about 2em" by its count of characters, not its drawn width; a 2em floor on a shorter one would pad it
  const fit = [...where].length <= 4 ? 'shrink-0' : 'min-w-[2em] shrink-[4]';
  return (
    <span className="flex min-w-0 overflow-hidden">
      <span className={`card-location truncate ${fit}`} title={cardLocation(card, cardDir(card) ?? undefined)}>
        {where}
      </span>
      {card.branch ? (
        <span className="card-branch min-w-0 truncate before:px-1 before:content-['·']" title={card.branch}>
          {card.branch}
        </span>
      ) : null}
    </span>
  );
}

/** The agent's kind: pane.agent's stable `name` ("claude", "codex") over displayName, which can be a richer label. */
const agentKind = ({ pane }: DashboardCard): string => pane.agent?.name || pane.agent?.displayName || 'agent';

/** The agents a list shows, most recent status change first; for an orchestrator (`scope`) only its account's. */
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
 * The State a list of agents draws and the touch handlers for its scroll container. While a finger is down the list
 * doesn't change at all (a rewrite mid-drag can cancel the scroll); the latest State shows on the macrotask after the
 * last finger lifts, so a still tap's click lands first, on the row it pressed.
 */
export function useHeldState(): [
  AppState | null,
  Pick<HTMLAttributes<HTMLElement>, 'onTouchStart' | 'onTouchEnd' | 'onTouchCancel'>,
] {
  const [state, setState] = useState(store.appState);
  const touching = useRef(false);
  useEffect(() => {
    const apply = (): void => {
      if (!touching.current) setState(store.appState);
    };
    apply();
    return subscribe(apply);
  }, []);
  const lift = (e: TouchEvent): void => {
    if (e.touches.length > 0) return; // other fingers still down
    touching.current = false;
    setTimeout(() => {
      if (!touching.current) setState(store.appState);
    }, 0);
  };
  return [
    state,
    {
      onTouchStart: () => {
        touching.current = true;
      },
      onTouchEnd: lift,
      onTouchCancel: lift,
    },
  ];
}

/** An agent in a Desk's column (desk/DeskPanel.tsx): its name, the time and status at its first line's end, its purpose,
 *  then one dim line (location, branch, kind or model). The row is one target, as a to-do item is: a click, a tap or
 *  Enter/Space opens its menu. With a mouse its actions (Ask, Open in herdr, ⋯) take the time's and status's place while
 *  it is hovered, focused or its menu open, each as tall as the line, so the row's height and the name stay put. On a
 *  touch screen a long press opens the menu's actions in a sheet, a swipe left uncovers Ask and More. Stop agent… only
 *  turns the row into its confirm (StopConfirm): its Stop alone sends. Ask quotes the agent into the Desk's composer,
 *  where the focus then stays (`leave`); off while the Desk's question is open (`askOff`).
 *  Blocked, it shows what it waits on in place of the dim line, not to answer there but as the way to its card in the
 *  Desk's chat: Answer…, its own click (nav.ts's answerAgent, after `close`, the drawer of Desks it is in). */
export function AgentRow({
  card,
  ask,
  askOff = false,
  close,
}: {
  card: DashboardCard;
  ask?: (card: DashboardCard) => void;
  askOff?: boolean;
  close?: (focus?: boolean) => void;
}) {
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
  const q = useQuestion(paneId, status === 'blocked');
  const asks = waitsOn(q, usePrompt(paneId, status === 'blocked' && q?.id === ''));
  // the focus, gone with what was picked (Stop agent…, Keep), onto the confirm's Keep and from there back onto the row
  const was = useRef(stopping);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (was.current !== stopping && focusLost()) (stopping ? keep : row).current?.focus({ preventScroll: true });
    was.current = stopping;
  }, [stopping]);
  if (stopping) {
    return (
      <StopConfirm
        name={cardTitle(card)}
        paneId={paneId}
        status={status}
        sent={stopping === 'sent'}
        keepRef={keep}
        back={() => setStopping(undefined)}
        send={() => setStopping('sent')}
      />
    );
  }
  // its menu's actions, which its sheet has too: Stop apart
  const groups: RowAction[][] = [
    [
      ...(wide ? [{ action: 'herdr', label: 'Open in herdr', run: () => focusInHerdr(paneId) }] : []),
      { action: 'show', label: wide ? 'Show here' : 'Open', run: () => showAgent(paneId) },
      ...(review
        ? [
            {
              action: 'review-open',
              label: 'Open review',
              run: () => {
                void openReview({ paneId });
              },
            },
            {
              action: 'review-stop',
              label: 'Stop review',
              run: () => {
                void stopReview(review.id);
              },
            },
          ]
        : canReview(store.appState, paneId)
          ? [
              {
                action: 'review',
                label: 'Review diff',
                run: () => {
                  void openReview({ paneId });
                },
              },
            ]
          : []),
      ...(ask
        ? [
            {
              action: 'ask',
              label: 'Ask the orchestrator',
              sub: askOff ? 'Answer its question first' : undefined,
              disabled: askOff,
              away: true,
              run: () => ask(card),
            },
          ]
        : []),
    ],
    [
      {
        action: 'stop',
        label: 'Stop agent…',
        sub: status === 'working' || status === 'blocked' ? 'Interrupts its turn' : undefined,
        color: 'var(--color-blocked)',
        away: true,
        run: () => setStopping('ask'),
      },
    ],
  ];
  const own =
    (run: () => void) =>
    (e: MouseEvent): void => {
      e.stopPropagation();
      run();
    }; // its own click, not the row's (its menu)
  // what a swipe left uncovers: its own colors, white on each (Ask's blue darkened, for its words)
  const uncovered = 'w-18 text-center text-[13px] font-semibold text-white disabled:opacity-50';
  return (
    <>
      <Menu {...menu}>
        {/* the vertical is the list's scroll, the horizontal the swipe's (touch-action) */}
        <div
          ref={sw.ref}
          {...sw.handlers}
          className="group/sw relative touch-pan-y touch-pinch-zoom overflow-hidden rounded-lg"
        >
          <div
            ref={sw.acts}
            data-agent-acts={paneId}
            className="absolute inset-y-0 right-0 hidden group-data-[swipe=left]/sw:flex"
          >
            {ask && (
              <UnstyledButton
                data-action="swipe-ask"
                disabled={askOff}
                className={`${uncovered} bg-[color-mix(in_srgb,var(--color-accent)_50%,var(--color-bg))]`}
                onClick={() => {
                  sw.shut();
                  ask(card);
                }}
              >
                Ask
              </UnstyledButton>
            )}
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
            <NavLink
              component="div"
              {...ROW_TARGET}
              ref={row}
              className={`agent-row rounded-lg touch:[-webkit-touch-callout:none] group-data-[swipe]/sw:bg-(--color-surface) ${ROW_CLASS}`}
              data-pane-id={paneId}
              data-agent-menu={paneId}
              noWrap
              // its actions stand a little past the body's right end, where a to-do item's do: not clipped there
              classNames={{ body: 'min-w-0 overflow-visible' }}
              label={
                <span className="flex items-center gap-2">
                  <span className="min-w-0 truncate">{cardTitle(card)}</span>
                  <span className="ml-auto" />
                  <RowActions>
                    <span className="flex items-center gap-2">
                      {rel ? <span className="text-[12px] text-(--color-text-dim)">{rel}</span> : null}
                      <StatusBadge status={status} small />
                    </span>
                    <>
                      {ask && (
                        <RowIcon
                          data-action="agent-ask"
                          label="Ask the orchestrator"
                          title={askOff ? 'Ask the orchestrator: answer its question first' : undefined}
                          disabled={askOff}
                          onClick={own(() => ask(card))}
                        >
                          {icon(BUBBLE, 14)}
                        </RowIcon>
                      )}
                      {wide && (
                        <RowIcon
                          data-action="agent-herdr"
                          label="Open in herdr"
                          onClick={own(() => focusInHerdr(paneId))}
                        >
                          {icon(OUT, 14)}
                        </RowIcon>
                      )}
                      {/* the row's own click: its menu */}
                      <RowIcon data-action="agent-more" label="More: open, stop…" title="Open, stop…">
                        {icon(DOTS, 14)}
                      </RowIcon>
                    </>
                  </RowActions>
                </span>
              }
              // spans (a row holds no <p>), each a line of its own; the purpose wraps, under the row's noWrap
              description={
                <>
                  {purpose ? (
                    <Text
                      span
                      className="card-purpose my-0.5 whitespace-normal text-(--color-text)"
                      fz={13}
                      lh={1.3}
                      lineClamp={2}
                      title={purpose}
                    >
                      {purpose}
                    </Text>
                  ) : null}
                  {asks ? (
                    // the way to its card in the Desk's chat: Answer… is its own click, not the row's
                    <span
                      className="mt-1 flex flex-col gap-1 rounded-r-lg border-l-3 border-(--color-blocked) bg-(--color-blocked)/8 px-2 py-1.5 whitespace-normal"
                      data-row-prompt={paneId}
                    >
                      <Text span fz={12} fw={600} c="blocked" truncate="end" data-asks-what="">
                        {asks.what}
                      </Text>
                      <Text
                        span
                        fz={13}
                        lh={1.35}
                        c="var(--color-text)"
                        className="whitespace-pre-line"
                        lineClamp={2}
                        title={asks.question}
                        data-asks-question=""
                      >
                        {asks.question}
                      </Text>
                      <span className="flex items-center gap-1.5">
                        <Button
                          size="compact-sm"
                          color="blocked"
                          className="touch:h-9"
                          data-action="answer"
                          onClick={own(() => answerAgent(paneId, close))}
                        >
                          Answer…
                        </Button>
                        {review && <ReviewMark />}
                      </span>
                    </span>
                  ) : (
                    <span className="flex min-w-0 items-center gap-2">
                      <CardWhere card={card} />
                      <Tag title={card.model ?? undefined}>{card.model ? modelLabel(card.model) : agentKind(card)}</Tag>
                      {review && <ReviewMark />}
                    </span>
                  )}
                </>
              }
            />
          </Menu.Target>
        </div>
        <Menu.Dropdown data-agent-more={paneId}>
          <RowMenuItems groups={groups} leave={leave} />
        </Menu.Dropdown>
      </Menu>
      {sheet.open && (
        <RowSheet
          title={`${cardTitle(card)} · ${status}`}
          label={`Agent: ${cardTitle(card)}`}
          hook={{ 'data-agent-sheet': paneId }}
          groups={groups}
          close={sheet.close}
        />
      )}
    </>
  );
}

/** A row's first line's end: what it says at rest (`children`' first) and, in the same place with a mouse, its actions
 *  (the second) while the row is hovered, focused or its menu open. One grid cell as wide as the wider of the two, so the
 *  name never moves for them nor runs under them. The actions' right end is a to-do item's (4px into the row's padding). */
function RowActions({ children: [rest, actions] }: { children: [ReactNode, ReactNode] }) {
  return (
    <span className="grid shrink-0 items-center justify-items-end">
      <span className="col-start-1 row-start-1 mouse:group-hover:invisible mouse:group-focus-visible:invisible mouse:group-has-focus-visible:invisible mouse:group-data-expanded:invisible">
        {rest}
      </span>
      <RowIcons className="col-start-1 row-start-1 -mr-1">{actions}</RowIcons>
    </span>
  );
}

/** What stopping an agent of status `status` cuts off (its row's confirm). */
const STOP_SAYS: Record<string, string> = {
  done: 'Its turn has ended: its pane closes.',
  idle: 'Its turn has ended: its pane closes.',
  working: 'It is working: its turn is cut off and its pane closes.',
  blocked: 'It is waiting on you: its turn is cut off and its pane closes.',
};

/** An agent's row once Stop agent… was picked: what stopping cuts off, Stop (`DELETE /api/panes/:id`, herdr's
 *  pane.close; its line then stays, a spinner in place of the buttons, until the State push drops the pane; a failure
 *  puts the row back) and Keep (Escape too), nothing sent. The two are as tall as a line; on a touch screen each takes
 *  taps on 44px, past what is drawn (its ::after, out of the box Mantine clips), as a to-do item's Undo. */
function StopConfirm({
  name,
  paneId,
  status,
  sent,
  keepRef,
  back,
  send,
}: {
  name: string;
  paneId: string;
  status: string;
  sent: boolean;
  keepRef: Ref<HTMLButtonElement>;
  back: () => void;
  send: () => void;
}) {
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
    // biome-ignore lint/a11y/useSemanticElements: two buttons, not a form's fields (a fieldset's border)
    <div
      data-agent-stop={paneId}
      data-own-escape=""
      role="group"
      aria-label={`Stop ${name}?`}
      className="rounded-lg border-l-3 border-(--color-blocked) bg-(--color-blocked)/8 px-3 py-2"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !sent) {
          e.stopPropagation();
          back();
        }
      }}
    >
      <Text fz={14}>
        Stop <b>{name}</b>?
      </Text>
      <Text fz={13} lh={1.35} c="dimmed">
        {STOP_SAYS[status] ?? 'Its pane closes, and the agent in it with it.'}
      </Text>
      <span className="mt-2 flex min-h-[26px] items-center gap-2">
        {sent ? (
          <Loader size={14} />
        ) : (
          <>
            <Button
              size="compact-sm"
              color="blocked"
              className={touch}
              data-action="stop-confirm"
              onClick={() => {
                void stop();
              }}
            >
              Stop
            </Button>
            <Button
              ref={keepRef}
              size="compact-sm"
              variant="default"
              className={touch}
              data-action="stop-keep"
              onClick={back}
            >
              Keep
            </Button>
          </>
        )}
      </span>
    </div>
  );
}

// Open in herdr: out, up and to the right
const OUT = <path d="M7 17 17 7M8 7h9v9" />;

/** What a blocked agent waits on, as its row says it: its transcript's question (questions.ts: how many, their headers, the
 *  first one), else what its screen shows (blocked-prompts.ts: a question, a permission); null, nothing read. */
function waitsOn(q: QuestionResponse | null, screen: RowPrompt | null): { what: string; question: string } | null {
  const qs = q?.questions ?? [];
  if (q?.id)
    return {
      what: [qs.length > 1 ? `${qs.length} questions` : 'A question', ...qs.map((x) => x.header).filter(Boolean)].join(
        ' · ',
      ),
      question: qs[0]?.question ?? '',
    };
  return (
    screen && {
      what: isQuestion(screen) ? 'A question' : 'Asks for permission',
      question: screen.question.replace(/\s*[╌┄─-]{8,}\s*/g, '\n'),
    }
  ); // its dashed rules: line breaks, as its card has them
}

/** Quotes agent `card` (its name, purpose, pane id and status) into Desk `desk`'s composer: an agent row's Ask. */
export function askAbout(desk: string, card: DashboardCard): void {
  const { pane, purpose } = card;
  setQuote(
    draftKey('', desk),
    agentQuote({
      name: cardTitle(card),
      purpose,
      paneId: pane.paneId,
      status: shownStatus(pane, store.seenDone) || 'unknown',
    }),
  );
}

// a card's small label: the agent kind (its model, when known: Claude Code's id on hover)
const Tag = ({ title, children }: { title?: string; children: string }) => (
  <Badge size="sm" radius="xl" bg="dark.6" c="dimmed" fw={600} tt="none" className="shrink-0" title={title}>
    {children}
  </Badge>
);

/** ⚙, Settings: the rail's (`rail`), else a topbar's on a phone, where there may be no rail (the screen with no Desk);
 *  none in a PC's topbar. */
export function SettingsButton({ rail = false }: { rail?: boolean }) {
  const wide = useWide();
  return rail || !wide ? (
    <TopbarIcon id="btn-settings" label="Settings" onClick={() => openSettings()}>
      &#9881;
    </TopbarIcon>
  ) : null;
}

/** A topbar's (or a drawer's) icon button, 44px. A button's props pass on (a menu's target gets its handlers and ref). */
export function TopbarIcon({
  label,
  children,
  ...rest
}: { label: string; children: string; 'data-action'?: string } & Omit<ComponentPropsWithRef<'button'>, 'children'>) {
  return (
    <ActionIcon
      variant="subtle"
      color="gray"
      size="xl"
      fz={20}
      className="text-(--color-text-dim) hover:text-(--color-text)"
      aria-label={label}
      {...rest}
    >
      {children}
    </ActionIcon>
  );
}
