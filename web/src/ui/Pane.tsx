/**
 * ui/Pane.tsx — an opened pane (#/pane/<id>, in ui/AgentDrawer.tsx's drawer, with the header pieces
 * here: PaneTitle, ViewToggle, AgentMenu) or an orchestrator's Desk (#/desk/<name>): Desk's topbar (with two or more
 * Desks their switcher, DeskSwitcher), Desk's status bar (one row: "Needs you · n" and the counts on a phone, its name on
 * a PC under the switcher, then usage, model and ⋮: Compact, Clear and Stop), its compaction's line, the composer, and a
 * pane's quick keys, around the pane's body. The
 * body (terminal, chat) is pane-view.ts, imperative, in #pane-view: created on mount, destroyed on
 * unmount, one at a time. Below it, while the view reports a prompt, the answer panel (PromptPanel.tsx).
 * A pane's chat is read-only: its composer and keys show with its terminal,
 * and while it works ■ Interrupt sends Esc.
 * An orchestrator's Desk (hl:<name>: no herdr pane, no terminal) sends through /api/orchestrators/:name/*,
 * has ■ on its chat's typing bubble (ChatLog.tsx's Typing), its usage, model and warnings on the status bar and its question (the
 * State's headless.pending) in HeadlessQuestions; no terminal and no keys. While the question is open the
 * composer is locked, its draft as it is (Composer's `locked`): the panel's Chat about this has a field of its own.
 * A question put off (the panel's Answer later, or the bridge's own: the State's headless.deferred) locks nothing: it
 * waits as a line above the composer, the same panel once tapped.
 * A Desk's composer also takes a quote (a Reply on a message in its chat, an Ask on a to-do item), shown above it and
 * sent before its text, and the repository a message is about; over it are the replies its orchestrator suggests
 * sending next (a tap sends one).
 * ■ on a Desk also brings the message just sent back into the composer (takeBack), to edit and send again.
 *
 * State pushes re-render it constantly. The composer's textarea is uncontrolled (React never sets its
 * value), so a push never resets what is being typed, an IME composition included.
 */
import { ActionIcon, Button, CloseButton, FileButton, Group, Image, Indicator, Menu, NativeSelect, Popover, SegmentedControl, Stack, Text, Textarea, UnstyledButton } from '@mantine/core';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { apiGet, apiPost, headlessName, orchestratorPost } from '../api.ts';
import { DESKTOP_QUERY, enterSends } from '../composer-keys.ts';
import { draftKey, getDraft, getQuote, getRepo, onQuote, onRepo, pruneDrafts, setDraft, setQuote, setRepo } from '../drafts.ts';
import { byUrgency, deskSummary, modelLabel, orchestratorStatus, type DashboardCard, type DeskSummary } from '../dashboard-group.ts';
import { fitImages, MAX_IMAGES, toAttachment, type ImageAttachment } from '../image.ts';
import { showToast } from '../notify.ts';
import { createPaneView, type PanelPrompt, type PaneView } from '../pane-view.ts';
import { openSettings } from '../nav.ts';
import { parseQuote, parseRepo, repoLine, type QuoteOf } from '../transcript.ts';
import { deskHash, orchestratorOfPane } from '../routes.ts';
import { emit, findPane, store, subscribe } from '../store.ts';
import { usePanel, useWide } from '../theme.ts';
import { dueLabel, linkLabel } from '../todos.ts';
import type { AppState, ConfigResponse, CritReview, HeadlessCompact, HeadlessModel, HeadlessUsage, InterruptResponse, OrchestratorView, ScheduleView } from '../types.ts';
import { QuoteText } from './ChatLog.tsx';
import { AgentRow, SettingsButton, TopbarIcon, agentCards, askAbout, orchestratorLabel, relativeTime, useHeldState } from './Dashboard.tsx';
import { StatusDot } from './Status.tsx';
import { addDesk } from './DeskSettings.tsx';
import { canReview, openReview, runningReview, stopReview, undelivered } from './Review.tsx';
import { openSchedules } from './Schedules.tsx';
import { NeedsBadge, NeedsButton, needsYou, useMinute } from './Todos.tsx';
import type { Topbar } from './App.tsx';
import { DeskPanel } from './DeskPanel.tsx';
import { openCompact, previewImage } from './Modals.tsx';
import { HeadlessQuestions, PromptPanel } from './PromptPanel.tsx';

type Mode = 'terminal' | 'chat';

// The open pane's view, and what it last reported for its pane, which its header shows too: whether the
// pane has a transcript (the terminal ⇄ chat toggle shows) and its mode (null: not reported yet). Keyed
// on the pane: a closing drawer's late unmount can't reset the next screen's.
let paneView: PaneView | null = null;
interface Toggle { shown: boolean; mode: Mode | null }
const NO_TOGGLE: Toggle = { shown: false, mode: null };
const toggles = new Map<string, Toggle>(); // per pane: a Desk waiting under a drawer keeps its own
const setToggle = (paneId: string, t: Partial<Toggle>): void => {
  toggles.set(paneId, { ...(toggles.get(paneId) ?? NO_TOGGLE), ...t });
  emit();
};
/** What `paneId`'s view last reported (nothing once it is gone). */
const useToggle = (paneId: string): Toggle => useSyncExternalStore(subscribe, () => toggles.get(paneId) ?? NO_TOGGLE);
const useAppState = (): AppState | null => useSyncExternalStore(subscribe, () => store.appState);
// What each Desk's latest reply suggests the user send next (pane-view's opts.suggest), by its pane: offered over its
// composer (SuggestionBar) until anything is sent from it.
const suggested = new Map<string, string[]>();
const NO_SUGGESTIONS: string[] = [];
/** Desk `paneId`'s composer now offers `list` ([]: nothing). */
export function setSuggestions(paneId: string, list: string[]): void {
  if (list.length) suggested.set(paneId, list);
  else if (!suggested.delete(paneId)) return;
  emit();
}
const useSuggestions = (paneId: string): string[] => useSyncExternalStore(subscribe, () => suggested.get(paneId) ?? NO_SUGGESTIONS);
// Each mounted composer's field, by its draft's key (drafts.ts): a Desk's stays mounted under an agent's drawer
const inputs = new Map<string, HTMLTextAreaElement>();
// and what else a mounted one holds, for a message coming back (takeBack): the quote and repository it shows, its images
const composers = new Map<string, { quote: () => string; repo: () => string; addImages: (more: ImageAttachment[]) => void }>();
// The text of each draft key's send in flight (the latest): a composer reopened meanwhile doesn't show
// it, so it isn't sent twice. Storage keeps it until the send succeeds: a reload mid-send can't lose it.
const sendingDrafts = new Map<string, string>();

/** `text`, written elsewhere and not sent (about a question that then went: PromptPanel.tsx's Chat about this), goes after
 *  the draft under `key`, never in its place; the composer on screen shows it, and with `focus` takes the typing on. */
function addToDraft(key: string, text: string, focus = false): void {
  const live = inputs.get(key);
  const draft = [live ? live.value : getDraft(key), text].filter(Boolean).join('\n\n'); // the field's: storage may keep none
  setDraft(key, draft);
  if (live) {
    live.value = draft;
    autoGrow(live);
    if (focus) live.focus();
  }
}

/** A new State: the answer panel follows the open pane's status. */
export function paneViewOnState(): void {
  paneView?.onState();
}

/** Leaving the pane (or Desk) on screen: its view stops, and its late responses do nothing. The
 *  toggle resets now, not at the unmount: the next screen renders before that. */
export function closePaneView(): void {
  paneView?.destroy();
  paneView = null;
  for (const id of toggles.keys()) if (id !== waitingPane) toggles.delete(id); // a waiting Desk's stays
}

// A Desk's view waiting under a drawer (suspended), until the drawer closes back onto it or the Desk goes.
let waiting: PaneView | null = null;
let waitingPane = '';
let paneViewPane = ''; // paneView's pane

/** A drawer opens over the Desk on screen: its view waits, its DOM as it is. */
export function suspendPaneView(): void {
  paneView?.suspend();
  waiting = paneView;
  waitingPane = paneView ? paneViewPane : '';
  paneView = null;
}

/** The drawer closed back onto that Desk: its view goes on (false: there was none, e.g. a stopped Desk). */
export function resumePaneView(): boolean {
  if (!waiting) return false;
  paneView = waiting;
  paneViewPane = waitingPane;
  waiting = null;
  waitingPane = '';
  paneView.resume();
  return true;
}

const KEYS: Array<[string, Record<string, unknown>]> = [
  ['Enter', { keys: ['enter'] }],
  ['⌫', { keys: ['backspace'] }],
  ['Esc', { keys: ['esc'] }],
  ['Ctrl+C', { keys: ['ctrl+c'] }],
  ['↑', { keys: ['up'] }],
  ['↓', { keys: ['down'] }],
  ['Tab', { keys: ['tab'] }],
  ['y', { text: 'y', enter: true }],
  ['n', { text: 'n', enter: true }],
  ['1', { text: '1' }],
  ['2', { text: '2' }],
  ['3', { text: '3' }],
];

const inputUrl = (paneId: string): string => `/api/panes/${encodeURIComponent(paneId)}/input`;

async function sendKey(paneId: string, payload: Record<string, unknown>): Promise<void> {
  try {
    await apiPost(inputUrl(paneId), payload);
    paneView?.echo();
  } catch (err) {
    showToast('Key send failed', (err as Error).message);
  }
}

/** A message an interrupt gave back (`m`: as sent) goes into the composer under `key` again, beside what is there, never
 *  in its place: its quote as the composer's when that has none (else it stays in the text, the Markdown it was sent as),
 *  its repository as the picker's the same way, its words after the draft (addToDraft), its images after those attached,
 *  as many as fit (they aren't kept as a draft: a composer gone meanwhile takes none). The field is focused, its caret at
 *  the end: to edit and send again. */
function takeBack(key: string, m: NonNullable<InterruptResponse['restore']>): void {
  const live = inputs.get(key), held = composers.get(key);
  const draft = live ? live.value : getDraft(key);
  const q = (held ? held.quote() : getQuote(key)) ? null : parseQuote(m.text); // on show, the one shown: storage may have kept none
  if (q) setQuote(key, q.line);
  const words = q ? q.body : m.text;
  const r = (held ? held.repo() : getRepo(key)) ? null : parseRepo(words);
  if (r) setRepo(key, r.path);
  addToDraft(key, r ? r.body : words);
  if (m.images?.length) held?.addImages(m.images);
  if (live) {
    live.focus();
    live.setSelectionRange(live.value.length, live.value.length);
    live.scrollTop = live.scrollHeight;
  }
  // a send still on its way is no draft: once sent, it goes from the composer (afterSend)
  if (draft && draft !== sendingDrafts.get(key)) showToast('Your message is back', 'After your draft: nothing was replaced.');
}

/** What a send of `text` leaves of `value` (a field's, the stored draft's) once it went through: nothing of `text`, so it
 *  is never sent twice, and what was put after it meanwhile (addToDraft: a message ■ gave back). Null: `value` is something
 *  else by now (typed on mid-send), and stays as it is. `latest`: no newer send is on its way; one that is took the field
 *  as it was, this text included, and what it took is its own to cut: nothing after this text is left then. */
const afterSend = (value: string, text: string, latest: boolean): string | null =>
  value === text ? '' : latest && text && value.startsWith(`${text}\n\n`) ? value.slice(text.length + 2) : null;

/** A Desk's ■. The bridge gives back the user's last message when no turn had ended since it was sent (most often
 *  sent a moment ago by mistake, or with a typo): it goes back into the composer (takeBack). */
async function interrupt(name: string): Promise<void> {
  try {
    const { restore } = await orchestratorPost<InterruptResponse>(name, 'interrupt');
    if (restore) takeBack(draftKey('', name), restore);
  } catch (err) {
    showToast('Interrupt failed', (err as Error).message);
  }
}

/** A running Desk's Clear and Stop (App.tsx's confirm flows) and its Reload, in its status bar's ⋮ (DeskMenu). */
export type DeskActions = { clear: () => void; stop: () => void; reload: () => void };

/** A pane, or (with `desk`: the orchestrator `name`) a running orchestrator's Desk. */
export function Pane({ paneId, desk, actions, name = '' }: { paneId: string; desk: boolean; actions?: DeskActions; name?: string }) {
  const state = useAppState();
  const { mode } = useToggle(paneId);
  const [prompt, setPrompt] = useState<PanelPrompt | null>(null); // the answer panel's, while blocked in chat
  const [jump, setJump] = useState<{ unread: boolean } | null>(null); // the chat's ↓, while scrolled up from its end
  const body = useRef<HTMLDivElement>(null);
  const own = useRef<PaneView | null>(null); // this screen's view (paneView: the one on show, a drawer's over a Desk)
  // Reads the screen first, then the scrollback, then polls and probes for a transcript.
  useEffect(() => {
    const view = createPaneView(body.current!, paneId, {
      showToggle: (shown) => setToggle(paneId, { shown }),
      modeChanged: () => setToggle(paneId, { mode: store.view.paneViewMode }),
      prompt: setPrompt,
      jump: (away, unread) => setJump(away ? { unread } : null),
      // a Desk's: beside its draft, but not while its question is open (the composer is locked then)
      reply: (quote) => {
        const hl = headlessName(paneId);
        if (hl && store.appState?.orchestrators?.find((o) => o.name === hl)?.headless?.pending) {
          showToast('Answer the question first', 'Replies wait while its question is open.');
          return;
        }
        setQuote(draftKey(paneId, name), quote);
      },
      todo: (line) => { void addToTodo(paneId, line); },
      suggest: (list) => setSuggestions(paneId, list),
      interrupt: () => { const hl = headlessName(paneId); if (hl) void interrupt(hl); },
    });
    paneView = own.current = view;
    paneViewPane = paneId;
    return () => {
      view.destroy();
      if (paneView === view) paneView = null;
      if (waiting === view) { waiting = null; waitingPane = ''; }
      toggles.delete(paneId);
      suggested.delete(paneId);
      setPrompt(null);
      setJump(null);
    };
  }, [paneId]);
  // while the orchestrator works: what it does, and its ■, at its chat's end (ChatLog.tsx's Typing)
  const working = findPane(paneId)?.pane?.agent?.status === 'working';
  // A pane's chat is for reading: typing and keys are its terminal's (one tap away). Shown until the
  // view is in chat: a bar showing up later would shrink a terminal already scrolled to its bottom
  // (hiding one grows the chat).
  const readOnly = !desk && mode === 'chat';
  const hl = headlessName(paneId);
  const headless = hl ? state?.orchestrators?.find((o) => o.name === hl)?.headless : null;
  const pending = headless?.pending;
  // a compaction: "compacting…" while it runs (the typing bubble says it), then how it went, until the next turn begins
  const compacting = headless?.compact?.state === 'running';
  const compacted = headless?.compact && !compacting ? compactLine(headless.compact) : null;
  const panel = usePanel();
  // a Desk's panel (a PC's, from PANEL_QUERY) after it, in #screen: the screen stays the same element as it comes and goes
  return (<>
    <div id="screen-pane" className={desk ? 'screen-desk' : undefined} style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
      {desk && <DeskStatus name={name} state={state} actions={actions} />}
      {/* the engine's (pane-view.ts): the terminal and the chat (its images and workers' names: ui/ChatLog.tsx) */}
      <div id="pane-view" ref={body} style={{ display: 'contents' }}></div>
      {/* over the chat's bottom-right corner, above whatever is under it; with nothing under it (a pane's chat
          at rest), above the phone's home indicator. On a PC at the readable column's edge. */}
      {jump && (
        <div className="relative z-[1] h-0 shrink-0">
          <Indicator className={`absolute right-4 lg:right-(--wide-gutter) ${readOnly && !working && !prompt ? 'bottom-[calc(var(--safe-bottom)+12px)]' : 'bottom-3'}`}
            color="accent" size={10} offset={5} withBorder disabled={!jump.unread}>
            <ActionIcon id="btn-chat-bottom" variant="default" size="xl" radius="xl" fz={18} className="shadow-md"
              aria-label={jump.unread ? 'Jump to the latest message (new messages)' : 'Jump to the latest message'} title="Jump to the latest message"
              onClick={() => own.current?.toBottom()}>&#8595;</ActionIcon>
          </Indicator>
        </div>
      )}
      {prompt && paneView && <PromptPanel paneId={paneId} prompt={prompt} view={paneView} />}
      {hl && headless && <HeadlessQuestions name={hl} pending={headless.pending} deferred={headless.deferred ?? []} keep={(text, focus) => addToDraft(draftKey(paneId, name), text, focus)} />}
      {/* how its last compaction went (the only place a failed one is told), until its next turn */}
      {desk && compacted && !working && (
        <Text id="desk-activity" ff="monospace" fz={12} c="dimmed" truncate py={6} className="shrink-0 px-4 border-t border-(--color-border) bg-(--color-bg) lg:px-(--wide-gutter)">
          {compacted}
        </Text>
      )}
      {/* what its chat's typing bubble shows (ChatLog.tsx's Typing), for a screen reader: always there, so a change is heard */}
      {desk && <div className="sr-only" role="status">{!working ? '' : compacting ? 'The orchestrator is compacting its conversation.' : 'The orchestrator is working on a reply.'}</div>}
      {/* Esc: Claude Code's interrupt, the one key a read-only chat keeps */}
      {readOnly && working && (
        <div className={`${BAR} px-3 pt-2 pb-[calc(var(--safe-bottom)+8px)]`}>
          <Button variant="default" fullWidth id="btn-pane-interrupt" onClick={() => { void sendKey(paneId, { keys: ['esc'] }); }}>&#9632; Interrupt</Button>
        </div>
      )}
      {/* hidden, not unmounted: what is typed stays, as across a terminal ⇄ chat switch */}
      <InputBar paneId={paneId} desk={desk} name={name} locked={!!pending} working={working} hidden={readOnly} />
    </div>
    {desk && panel && <DeskPanel name={name} />}
  </>);
}

/** The bar under a pane or a Desk: its composer and, a pane's (a Desk has no terminal), the terminal keys, a row that
 *  scrolls sideways, its scrollbar hidden. */
export function InputBar({ paneId, desk, name, locked, working = false, hidden = false }: { paneId: string; desk: boolean; name: string; locked: boolean; working?: boolean; hidden?: boolean }) {
  return (
    <div className={`input-bar ${BAR} pb-(--safe-bottom)`} style={hidden ? { display: 'none' } : undefined}>
      <Composer paneId={paneId} desk={desk} name={name} locked={locked} working={working} />
      {!desk && (
        <div id="quickkey-row" className="flex gap-1.5 overflow-x-auto px-3 pb-2 [scrollbar-width:none] lg:px-(--wide-gutter)">
          {KEYS.map(([label, payload]) => (
            <Button key={label} className={QKEY} variant="default" size="compact-md" h={36} radius={6} ff="monospace" fz={12} fw={400}
              onClick={() => { void sendKey(paneId, payload); }}>{label}</Button>
          ))}
        </div>
      )}
    </div>
  );
}

// On a phone a Desk's topbar is the Desks' switcher (deskTopbar, stoppedDeskTopbar; with a single Desk too, so "+", one
// more Desk, is always in sight after the last): every
// Desk, the one on show marked, a stopped one dimmed (its Desk has Start), each with its status and what waits on the user
// there (Todos.tsx's needsYou). It scrolls sideways, its scrollbar hidden: it keeps the Desk on show in view, clear of the
// fades (as it mounts: each route render mounts the topbar afresh), and an edge with more past it fades out (`data-fade`,
// style.css).
const SWITCH_FADE = 28; // px, style.css's .desk-switch mask
function DeskSwitcher({ name }: { name: string }) {
  const state = useAppState();
  const now = useMinute();
  const box = useRef<HTMLDivElement>(null);
  const fade = (): void => {
    const el = box.current;
    if (!el) return;
    const start = el.scrollLeft > 1, end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    const v = start && end ? 'both' : start ? 'start' : end ? 'end' : '';
    if (v) el.dataset.fade = v; else delete el.dataset.fade;
  };
  useLayoutEffect(() => {
    const el = box.current, on = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !on) return;
    const r = el.getBoundingClientRect(), b = on.getBoundingClientRect();
    if (b.left < r.left + SWITCH_FADE) el.scrollLeft -= r.left + SWITCH_FADE - b.left;
    else if (b.right > r.right - SWITCH_FADE) el.scrollLeft += b.right - (r.right - SWITCH_FADE);
  }, [name]);
  useLayoutEffect(fade); // each render: a Desk or a count may have come or gone
  useEffect(() => {
    const el = box.current!;
    el.addEventListener('scroll', fade, { passive: true });
    const resized = new ResizeObserver(fade);
    resized.observe(el);
    return () => { el.removeEventListener('scroll', fade); resized.disconnect(); };
  }, []);
  return (
    <Group ref={box} className="desk-switch min-w-0 overflow-x-auto [scrollbar-width:none]" gap={6} wrap="nowrap">
      {(state?.orchestrators ?? []).map((o) => {
        const pane = o.paneId ? findPane(o.paneId)?.pane : undefined;
        const on = o.name === name;
        return (
          <Button key={o.name} className={`desk-switch-btn shrink-0 ${on ? 'border-(--color-accent) text-(--color-text)' : 'bg-transparent text-(--color-text-dim)'}`}
            variant="default" size="compact-sm" radius="xl" fz={13} fw={600} opacity={o.paneId ? undefined : 0.55}
            aria-current={on ? 'page' : undefined} data-stopped={o.paneId ? undefined : ''} data-orch={o.name} data-pane-id={o.paneId ?? undefined}
            leftSection={<StatusDot status={orchestratorStatus(o, pane, store.seenDone)} />} rightSection={<NeedsBadge n={needsYou(o, state!, now)} />}
            onClick={() => { location.hash = deskHash(o.name); }}>
            {orchestratorLabel(o)}
          </Button>
        );
      })}
      {/* one more Desk: after the last, as the PC's rail has it */}
      <ActionIcon id="btn-desk-add" className="shrink-0 bg-transparent text-(--color-text-dim)" variant="default" radius="xl" size={26} fz={16}
        aria-label="Add a Desk" onClick={addDesk}>+</ActionIcon>
    </Group>
  );
}

// A Desk's topbar title: on a phone the Desks' switcher, however many there are; on a PC the Desk's own (its name and
// status: the sidebar beside it lists the Desks)
function DeskTopTitle({ name, own }: { name: string; own: ReactNode }) {
  return useWide() ? own : <DeskSwitcher name={name} />;
}

// A Desk's topbar's right: on a PC the Desk's own tools (DeskTools: its status bar has them on a phone), else ⚙
function DeskTopRight({ name, actions }: { name: string; actions?: DeskActions }) {
  return useWide() ? <DeskTools name={name} actions={actions} /> : <SettingsButton />;
}

// A Desk's own tools, in a row: its usage and model, and, while it runs, the orchestrator's ⋮ (DeskMenu: its conversation,
// `actions`, Compact, Clear, Stop).
function DeskTools({ name, actions, className }: { name: string; actions?: DeskActions; className?: string }) {
  const now = useMinute();
  const self = useAppState()?.orchestrators?.find((o) => o.name === name);
  const usage = self?.headless.usage ? <Usage usage={self.headless.usage} now={now} /> : null;
  return (
    <Group className={`desk-tools ${className ?? ''}`} gap={10}>
      {usage}
      {self && <ModelPicker o={self} />}
      <DeskMenu name={name} o={self} actions={actions} />
    </Group>
  );
}

// Desk status bar, one row (wrapping where it must): "Needs you · n" (its account's blocked agents, its own question, its
// to-do items: Todos.tsx's NeedsButton, a popover), the counts of its agents (AgentsButton, a popover of them), then on a
// phone at the right the Desk's own tools (DeskTools: on a PC, WIDE_QUERY, the topbar is the Desk's header, its name and
// status, then its tools). Under it its warnings (`clear`: their Clear, on a stopped Desk too). From PANEL_QUERY the
// Desk's panel beside it (ui/DeskPanel.tsx) has what the two popovers have: only the warnings then, and no bar without any.
export function DeskStatus({ name, state, actions, clear = actions?.clear }:
  { name: string; state: AppState | null; actions?: DeskActions; clear?: () => void }) {
  const now = useMinute();
  const wide = useWide(); // as the sidebar's (App.tsx)
  const panel = usePanel();
  const self = state?.orchestrators?.find((o) => o.name === name);
  const warnings = self && <HeadlessWarnings o={self} reviews={undelivered(state, name)} clear={clear} />;
  if (panel) return self && (self.headless.warnings.length || failingSchedules(self).length || undelivered(state, name).length) ? <Stack id="desk-status" gap={8} py={8} className={`px-3.5 ${STATUS_BAR}`}>{warnings}</Stack> : null;
  if (!state) return <Stack id="desk-status" className={STATUS_BAR}></Stack>;
  const s = deskSummary(agentCards(state, self), store.seenDone);
  return (
    <Stack id="desk-status" gap={8} py={8} className={`px-3.5 ${STATUS_BAR}`}>
      <Group className="desk-row" gap="6px 14px">
        {self && <NeedsButton o={self} s={s} n={needsYou(self, state, now)} now={now} />}
        <AgentsButton name={name} s={s} />
        {!wide && <DeskTools name={name} actions={actions} className="ml-auto" />}
      </Group>
      {warnings}
    </Stack>
  );
}

// A Desk's counts of its agents (`s`; the blocked ones are on Needs you), the way to them: an outlined pill, as its other
// buttons (below sm only the numbers: the words come back with the room). A tap opens the popover under it, as Needs you's
// does (Todos.tsx's NeedsButton: as wide as a phone allows, no taller than the room below it; Escape, a tap outside, a tap
// on it again and leaving the screen close it; the focus goes into it and back): its account's agents, blocked first, then
// working, done and idle (byUrgency): a phone's list of them. A tap on a row opens its menu (Dashboard.tsx's AgentRow): Open
// (on a PC Open in herdr, then Show here), Ask the orchestrator about it (on a running Desk: the popover closes, the focus
// stays in the composer), Stop. It holds
// still while a finger is down (useHeldState), and keeps its scrollTop when a push reorders the rows (no scroll
// anchoring: Chrome's would scroll it after the row it anchored on).
function AgentsButton({ name, s }: { name: string; s: DeskSummary }) {
  const [opened, setOpened] = useState(false);
  const [asked, setAsked] = useState(false); // closed by an Ask: the focus stays in the composer
  const [held, hold] = useHeldState();
  useEffect(() => {
    if (!opened) return;
    const close = (): void => setOpened(false);
    addEventListener('hashchange', close);
    return () => removeEventListener('hashchange', close);
  }, [opened]);
  const o = held?.orchestrators.find((x) => x.name === name);
  const cards = byUrgency(agentCards(held, o), store.seenDone);
  // as the Desk panel's: its account's agents only (`agents` known), the orchestrator's tools refuse any other
  const ask = o?.paneId && o.agents ? (c: DashboardCard): void => { askAbout(name, c); setAsked(true); setOpened(false); } : undefined;
  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-start" width="min(400px, calc(100vw - 24px))" radius="md" shadow="md"
      trapFocus returnFocus={!asked} middlewares={{ shift: { padding: 12 }, size: { padding: 12 } }} closeOnEscape={false}>
      <Popover.Target>
        <Button {...SMALL} className="desk-counts shrink-0 bg-transparent hover:bg-(--color-surface-2)" classNames={{ label: 'gap-x-3' }} size="compact-sm" fz={13} fw={400}
          data-action="agents" title="Agents" aria-label={`Agents: ${s.working} working, ${s.done} done, ${s.idle} idle`}
          rightSection={<span className="text-[10px]" aria-hidden="true">&#9662;</span>} onClick={() => { setAsked(false); setOpened(!opened); }}>
          <span data-count=""><Dot status="working" />{s.working}<span className="max-sm:hidden"> working</span></span>
          <span data-count=""><Dot status="done" />{s.done}<span className="max-sm:hidden"> done</span></span>
          <span data-count=""><Dot status="idle" />{s.idle}<span className="max-sm:hidden"> idle</span></span>
        </Button>
      </Popover.Target>
      {/* Mantine's own Escape (closeOnEscape) would take one meant for a row's menu inside it too, as NeedsButton's */}
      <Popover.Dropdown className="overflow-y-auto overscroll-contain [overflow-anchor:none]" p={6} data-agents-list="" {...hold}
        onKeyDownCapture={(e) => { if (e.key === 'Escape' && !(e.target as Element).closest('[role="menu"]')) setOpened(false); }}>
        {cards.length ? cards.map((c) => <AgentRow key={c.pane.paneId} card={c} ask={ask} askOff={!!o?.headless?.pending} />) : <Text c="dimmed" fz={13} px={12} py={8}>No active agents.</Text>}
      </Popover.Dropdown>
    </Popover>
  );
}

// Desk's status bar, on the surface below the topbar (padding as classes: Mantine's px, inline, would beat lg:)
const STATUS_BAR = 'shrink-0 border-b border-(--color-border) bg-(--color-surface) lg:px-(--wide-gutter)';
// Desk's small outlined buttons (■, a warning's): dim text unless given a color
const SMALL = { variant: 'default', size: 'compact-xs', radius: 'xl', fz: 12, fw: 600, c: 'dimmed', className: 'bg-transparent hover:bg-(--color-surface-2)' } as const;
// a count's dot, before its number
const Dot = ({ status }: { status: string }) => <span className="mr-[5px] inline-block align-[1px]"><StatusDot status={status} /></span>;

const STALE_LIMITS_MS = 10 * 60_000;
const pct = (n: number): string => `${Math.round(n)}%`;

/** A Desk's limits by the name it shows: 5h, 7d, then each per-model one by its model's name in lower case (fable). */
const limits = (u: HeadlessUsage) =>
  [['5h', u.fiveHour], ['7d', u.sevenDay], ...(u.scoped ?? []).map((w) => [w.name.toLowerCase(), w] as const)] as const;

/** The usage parts a headless Desk shows: its limits (stale: read over 10 min ago) and the context,
 *  each only when known. */
export function usageParts(u: HeadlessUsage, now: number): Array<{ text: string; stale: boolean; high?: boolean }> {
  const stale = !u.at || now - u.at > STALE_LIMITS_MS;
  const parts: Array<{ text: string; stale: boolean; high?: boolean }> = [];
  for (const [name, w] of limits(u)) if (w) parts.push({ text: `${name} ${pct(w.utilization * 100)}`, stale });
  if (u.contextPct != null) parts.push({ text: `ctx ${pct(u.contextPct)}`, stale: false, ...(u.contextPct >= COMPACT_HINT_PCT && { high: true }) });
  return parts;
}

/** How long until `at`, as a limit's countdown says it: whole minutes, rounded up (so 1m until the moment itself),
 *  in its two largest units, a zero one left out (45m, 2h13m, 2h, 3d4h); '' once it has come. */
export function untilText(at: number, now: number): string {
  const m = Math.ceil((at - now) / 60_000);
  if (m <= 0) return '';
  const [d, h, min] = [Math.floor(m / 1440), Math.floor(m / 60) % 24, m % 60];
  return d ? `${d}d${h ? `${h}h` : ''}` : h ? `${h}h${min ? `${min}m` : ''}` : `${min}m`;
}

/** The usage popover's rows: each known limit, its use and when it resets (Claude Code's `resetsAt`): the time
 *  left and the clock time, or that it has reset since it was read. */
export function resetRows(u: HeadlessUsage, now: number): Array<{ name: string; used: string; when: string }> {
  const rows: Array<{ name: string; used: string; when: string }> = [];
  for (const [name, w] of limits(u)) {
    if (!w) continue;
    const left = untilText(w.resetsAt, now), clock = dueLabel(w.resetsAt, now).text;
    rows.push({ name, used: pct(w.utilization * 100), when: !w.resetsAt ? 'reset time unknown' : left ? `resets in ${left} · ${clock}` : `has reset (${clock})` });
  }
  return rows;
}

// The usage figures (`now`: DeskStatus's useMinute, so an open popover's countdowns tick at each minute's start). With a
// limit known, they are a button opening a popover of when each resets (Escape, a tap outside close it; the focus
// goes into it and back, as Needs you's does).
function Usage({ usage, now }: { usage: HeadlessUsage; now: number }) {
  const [opened, setOpened] = useState(false);
  const parts = usageParts(usage, now);
  if (!parts.length) return null;
  const text = (
    <Text id="desk-usage" span fz={12} c="dimmed" className="tabular-nums">
      {parts.map((p, i) => <span key={p.text} className={p.stale ? 'stale opacity-50' : p.high ? 'high text-(--color-blocked)' : undefined}>{i ? ` · ${p.text}` : p.text}</span>)}
    </Text>
  );
  const rows = resetRows(usage, now);
  if (!rows.length) return text;
  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" radius="md" shadow="md" trapFocus returnFocus middlewares={{ shift: { padding: 12 } }}>
      <Popover.Target>
        <UnstyledButton data-action="usage" title="When the usage limits reset" className="-mx-1 flex rounded-sm px-1 hover:bg-(--color-surface-2)"
          onClick={() => setOpened(!opened)}>
          {text}
        </UnstyledButton>
      </Popover.Target>
      <Popover.Dropdown data-usage-resets="" px={14} py={10}>
        <div className="grid grid-cols-[auto_auto_auto] gap-x-3 gap-y-1.5 text-[13px] tabular-nums">
          {rows.map((r) => (
            <div key={r.name} data-limit={r.name} className="contents">
              <span className="font-semibold">{r.name}</span><span className="text-right">{r.used}</span><span className="text-(--color-text-dim)">{r.when}</span>
            </div>
          ))}
        </div>
      </Popover.Dropdown>
    </Popover>
  );
}

/** From this much of its context in use, the Desk suggests a Compact (the ctx and the button in orange); it never runs one. */
export const COMPACT_HINT_PCT = 70;

/** A compaction that has ended, as the line over the composer says it. */
export function compactLine(c: HeadlessCompact): string {
  if (c.state === 'failed') return `compact failed: ${c.error}`;
  if (c.to == null) return 'compacted';
  return `compacted: ctx ${c.from == null ? '' : `${pct(c.from)} → `}${pct(c.to)}`;
}

// A running Desk's ⋮ (`actions`; a stopped one has none: its Start is all it does), at its status bar's end (as a pane's is in
// its drawer's header: AgentMenu): what is done to its conversation. Compact… (Modals.tsx's dialog: its focus, then /compact;
// between turns only, as the bridge allows), Reload rules while its child runs on rules from before the file changed (the
// same session started again: App.tsx's flow, as the Rules sheet's Reload now), Clear and Stop, each through its
// confirmation. Its settings (Rules, Schedules, its entry of config.json) are in Settings' Desks. ■ stays one tap away on the
// chat's typing bubble: it only ends the turn. Once the context is COMPACT_HINT_PCT full, a small orange dot on ⋮ and the context
// on Compact… suggest it.
function DeskMenu({ name, o, actions }: { name: string; o?: OrchestratorView; actions?: DeskActions }) {
  const h = o?.headless;
  const ctx = h?.usage?.contextPct;
  const hint = ctx != null && ctx >= COMPACT_HINT_PCT;
  const busy = h?.status === 'working' || h?.status === 'blocked';
  const item = { className: 'min-h-11', fz: 'md' } as const;
  if (!actions) return null;
  return (
    <Indicator color="blocked" size={7} offset={3} disabled={!hint} data-hint={hint ? '' : undefined}>
      <Menu id="btn-desk-menu" position="bottom-end" width={240} radius="md">
        <Menu.Target>
          {/* ⋮ as an agent row's (Dashboard.tsx's MoreMark), but a button of its own (a Desk's bar has no row), in the bar's
              34×22, on the line as a Button sits */}
          <ActionIcon variant="subtle" color="gray" size={22} w={34} className="align-middle text-(--color-text-dim) hover:text-(--color-text)"
            aria-label={hint ? `Orchestrator actions (ctx ${pct(ctx)}: Compact suggested)` : 'Orchestrator actions'}>&#8942;</ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>Conversation</Menu.Label>
          <Menu.Item id="hm-compact" {...item} disabled={busy} onClick={() => openCompact(name)}
            rightSection={busy ? <Text span fz={12} c="dimmed">after this turn</Text> : hint ? <Text span fz={12} c="blocked">ctx {pct(ctx)}</Text> : null}>
            Compact…
          </Menu.Item>
          {h?.rulesStale && (
            <Menu.Item id="hm-reload" {...item} disabled={busy} onClick={actions.reload}
              rightSection={<Text span fz={12} c="dimmed">{busy ? 'after this turn' : 'rules changed'}</Text>}>
              Reload rules
            </Menu.Item>
          )}
          <Menu.Item id="hm-clear" {...item} onClick={actions.clear}>Clear (fresh session)…</Menu.Item>
          <Menu.Divider />
          <Menu.Item id="hm-stop" {...item} color="var(--color-blocked)" onClick={actions.stop}>Stop…</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Indicator>
  );
}

// An orchestrator's model, from Claude Code's /model list (none until a child of this bridge gave
// it): it shows the model in effect (a resumed session keeps the one it last ran on), and a pick
// switches to it in place, or for its next start when stopped; not while a turn runs (the bridge
// refuses that too).
function ModelPicker({ o }: { o: OrchestratorView }) {
  const h = o.headless;
  if (!h.models.length) return null;
  // the entry for the model in effect: the choice when it stands for it, else the first that does, else
  // the model itself, unlisted, so any pick is a change; not said yet (just started, or picked while
  // stopped): the choice, or '…' for none
  const base = (id: string): string => id.replace(/\[.*\]$/, ''); // opus[1m] is opus
  const runs = (m?: HeadlessModel): boolean => !!m && base(m.resolvedModel) === base(h.activeModel);
  const chosen = h.models.find((m) => m.value === h.model);
  const current = !h.activeModel || runs(chosen) ? h.model : h.models.find(runs)?.value ?? h.activeModel;
  const data = [...(h.models.some((m) => m.value === current) ? [] : [{ value: current, label: current || '…', disabled: true }]),
    ...h.models.map((m) => ({ value: m.value, label: m.displayName }))];
  const pick = async (model: string): Promise<void> => {
    try {
      await orchestratorPost(o.name, 'model', { model });
    } catch (err) {
      // model_pending: Claude Code hasn't answered yet, and the Desk shows the model once it does
      showToast((err as { code?: string }).code === 'model_pending' ? 'Model change pending' : 'Model not changed', (err as Error).message);
    }
  };
  return (
    <NativeSelect id="desk-model" size="xs" w="max-content" aria-label="Model" value={current} disabled={h.status === 'working' || h.status === 'blocked'}
      data={data} onChange={(e) => { void pick(e.currentTarget.value); }} />
  );
}

/** The schedules whose last run failed (the State's), the latest failure last. */
const failingSchedules = (o: OrchestratorView): ScheduleView[] =>
  (o.schedules ?? []).filter((v) => v.last?.ok === false).sort((a, b) => a.last!.at - b.last!.at);

// An orchestrator's warnings, one line each (what went wrong, since when) with what it offers: ■ (interrupt) and Clear. And
// its schedules that failed last (the web's own line: their sheet says why), with Open, their sheet (ui/Schedules.tsx). And
// its reviews in crit that finished with no one to take them (ui/Review.tsx): Copy, Show (the message), Dismiss.
function HeadlessWarnings({ o, reviews, clear }: { o: OrchestratorView; reviews: CritReview[]; clear?: () => void }) {
  const warnings = o.headless.warnings;
  const failing = failingSchedules(o);
  if (!warnings.length && !failing.length && !reviews.length) return null;
  return (
    <Stack id="desk-warnings" className="desk-warnings" gap={6}>
      {reviews.map((r) => <UndeliveredReview key={r.id} review={r} />)}
      {failing.length > 0 && (
        <Group className="desk-warning" data-kind="schedules" gap="4px 8px" fz={12} c="blocked">
          <Text inherit flex="1 1 200px" miw={0} className="wrap-anywhere">
            {`⚠ ${failing.length > 1 ? 'Schedules' : 'Schedule'} ${failing.map((v) => v.id).join(', ')} failing`}
            <Text span inherit c="dimmed">{` · ${relativeTime(failing.at(-1)!.last!.at) || 'now'}`}</Text>
          </Text>
          <Button {...SMALL} data-action="schedules" onClick={() => openSchedules(o.name)}>Open</Button>
        </Group>
      )}
      {warnings.map((w) => (
        <Group key={w.kind} className="desk-warning" data-kind={w.kind} gap="4px 8px" fz={12} c="blocked">
          <Text inherit flex="1 1 200px" miw={0} className="wrap-anywhere">{`⚠ ${w.message}`}<Text span inherit c="dimmed">{` · ${relativeTime(w.since) || 'now'}`}</Text></Text>
          <Group gap={6}>
            {w.actions.includes('interrupt') && <Button {...SMALL} data-action="interrupt" onClick={() => { void interrupt(o.name); }}>&#9632; Interrupt</Button>}
            {w.actions.includes('clear') && clear && <Button {...SMALL} data-action="clear" onClick={clear}>Clear</Button>}
          </Group>
        </Group>
      ))}
    </Stack>
  );
}

// A review in crit that finished with no one to take its comments (its agent gone; a PR's worker gone and its Desk
// stopped or asking): Copy (the message, to paste where it should go), Show (the message, to select where there is no
// clipboard), Dismiss (DELETE /api/crit/<id>).
function UndeliveredReview({ review }: { review: CritReview }) {
  const [shown, setShown] = useState(false);
  const text = review.undelivered ?? '';
  const copy = (): void => {
    if (!navigator.clipboard) { setShown(true); return; }
    navigator.clipboard.writeText(text).then(() => showToast('Copied', 'Your review, to paste where it should go'), () => setShown(true));
  };
  return (
    <Stack className="desk-warning" data-kind="review" data-review={review.id} gap={4}>
      <Group gap="4px 8px" fz={12} c="blocked">
        <Text inherit flex="1 1 200px" miw={0} className="wrap-anywhere">
          {`⚠ Your review ${review.url ? `of ${linkLabel(review.url) ?? review.url} ` : ''}in crit finished, but no one could take it`}
        </Text>
        <Group gap={6}>
          <Button {...SMALL} data-action="review-copy" onClick={copy}>Copy</Button>
          <Button {...SMALL} data-action="review-show" onClick={() => setShown(!shown)}>{shown ? 'Hide' : 'Show'}</Button>
          <Button {...SMALL} data-action="review-dismiss" onClick={() => { void stopReview(review.id); }}>Dismiss</Button>
        </Group>
      </Group>
      {shown && <Text component="pre" fz={12} className="m-0 max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere" data-review-text>{text}</Text>}
    </Stack>
  );
}

// the bottom bars: the composer's and a read-only chat's ■
const BAR = 'shrink-0 border-t border-(--color-border) bg-(--color-surface)';
// a quick key: dim, the accent while pressed
const QKEY = 'qkey shrink-0 text-(--color-text-dim) active:border-(--color-accent) active:bg-(--color-accent) active:text-white';

// what the composer says it sends a quote of
const QUOTING: Record<QuoteOf, string> = {
  you: 'Replying to the orchestrator', me: 'Replying to your message', notice: 'Replying to a Yoicks notice', todo: 'Asking about a to-do',
  agent: 'Asking about an agent', add: 'Adding to the to-do list', // only as ■ gives one back: Add to to-do sends its line at once
};

/** A Desk message's Add to to-do: its line sent alone, at once, as a suggestion's tap is (the composer as it is); the
 *  orchestrator puts what the message leaves to the user on the to-do list and says so (rules.md). Not while its question
 *  is open (the bridge would refuse it). */
async function addToTodo(paneId: string, line: string): Promise<void> {
  const hl = headlessName(paneId);
  if (!hl) return;
  if (store.appState?.orchestrators?.find((o) => o.name === hl)?.headless?.pending) {
    showToast('Answer the question first', 'Messages wait while its question is open.');
    return;
  }
  try {
    await orchestratorPost(hl, 'send', { text: line });
    setSuggestions(paneId, []); // anything sent answers the reply they were for
    paneView?.echo();
    showToast('Sent', 'The orchestrator adds it to your to-do list.');
  } catch (err) {
    if ((err as { code?: string }).code === 'question_pending') showToast('Not sent: a question came first', 'Answer it first.');
    else showToast('Send failed', (err as Error).message);
  }
}

const autoGrow = (t: HTMLTextAreaElement): void => {
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight, 120)}px`;
};

// The one composer: an agent's pane and an orchestrator's Desk alike. On a touch device Enter
// inserts a newline and only the Send button sends, so the phone keyboard can't fire off half-typed
// commands; on a PC Enter sends and Shift+Enter inserts a newline (composer-keys.ts). What is typed is
// kept as the Desk's (`name`) or the pane's draft (drafts.ts) until it is sent. A headless
// orchestrator's also takes images (+, or pasted), shown above it until sent (not kept as a draft).
// While its question is open (`locked`) it takes nothing, its draft, quote and images as they are, Enter
// and Send doing nothing: what is written about the question goes from the panel's own field
// (PromptPanel.tsx's Chat about this), never from here.
// A draft's quote (drafts.ts: a Desk's Reply, Ask on a to-do item) shows above it, ✕ drops it, and the
// message sends it first. Nothing but a sent message empties the field: a quote is set beside the draft,
// and text handed over from elsewhere goes after it (addToDraft). A Desk's message can also name the
// repository it is about (RepoPicker, beside +): shown above it as a quote is, sent after the quote, then
// dropped; none, the orchestrator chooses. Over it, what the Desk's latest reply suggests sending next (SuggestionBar):
// a tap sends one as written, its pencil puts it into the field; anything sent takes them away. None while it works
// (`working`): the turn has no settled reply yet, and the bar, gone a moment later as the transcript catches up,
// would drop the chat's ■ by its height as the thumb reaches for it.
function Composer({ paneId, desk, name, locked = false, working = false }:
  { paneId: string; desk: boolean; name: string; locked?: boolean; working?: boolean }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const resetPicker = useRef<() => void>(null);
  const key = draftKey(paneId, desk ? name : undefined);
  const [placeholder] = useState(() => (desk ? `Message ${orchestratorLabel(orchestratorOfPane(store.appState, paneId))}…` : 'Send text…'));
  const [quote, setShownQuote] = useState(() => getQuote(key));
  useEffect(() => {
    setShownQuote(getQuote(key));
    // a Reply or an Ask: to type at once (in the tap, so a phone's keyboard opens)
    return onQuote((k, line) => {
      if (k !== key) return;
      setShownQuote(line);
      if (line) input.current?.focus();
    });
  }, [key]);
  const q = quote ? parseQuote(quote) : null;
  const shownQuote = useRef(quote);
  shownQuote.current = quote;
  const hl = headlessName(paneId); // no pane to type into: its message goes to the bridge's child
  const [repo, setShownRepo] = useState(() => (hl ? getRepo(key) : ''));
  useEffect(() => {
    if (!hl) return;
    setShownRepo(getRepo(key));
    return onRepo((k, path) => { if (k === key) setShownRepo(path); });
  }, [key]);
  const shownRepo = useRef(repo);
  shownRepo.current = repo;
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const shown = useRef(images);
  shown.current = images;
  // every change goes by the latest list, so two before the next render (a send answered as a picked image is ready, a
  // message coming back) both count
  const setShown = (next: ImageAttachment[]): void => { shown.current = next; setImages(next); };
  const sendingImages = useRef(false);
  const [preparing, setPreparing] = useState(0); // images being scaled: no send until they are there
  const addImages = (added: ImageAttachment[]): void => {
    const next = fitImages(shown.current, added);
    if (next.length < shown.current.length + added.length) showToast('Not every image was added', `At most ${MAX_IMAGES}, 1 MB in all, per message`);
    setShown(next);
  };
  const attach = async (files: File[]): Promise<void> => {
    const picked = files.filter((f) => f.type.startsWith('image/'));
    if (!picked.length) return;
    let added: ImageAttachment[];
    setPreparing((n) => n + 1);
    try {
      added = await Promise.all(picked.map(toAttachment));
    } catch {
      showToast('Image not added', 'This browser could not read it');
      return;
    } finally {
      setPreparing((n) => n - 1);
    }
    addImages(added);
  };
  useLayoutEffect(() => {
    const t = input.current!;
    inputs.set(key, t);
    composers.set(key, { quote: () => shownQuote.current, repo: () => shownRepo.current, addImages });
    const stored = getDraft(key);
    const draft = sendingDrafts.get(key) === stored ? '' : stored;
    if (draft) {
      t.value = draft;
      autoGrow(t);
    }
    return () => {
      if (inputs.get(key) !== t) return;
      inputs.delete(key);
      composers.delete(key);
    };
  }, [paneId, key]);

  const send = async (): Promise<void> => {
    const t = input.current!;
    const text = t.value;
    const sent = shown.current;
    if ((!text && !sent.length && q?.of !== 'add') || sendingImages.current || preparing || locked) return; // an Add to to-do ■ gave back: its line alone
    sendingImages.current = sent.length > 0; // an upload takes a while: a second tap mustn't send them twice
    const line = q?.line ?? ''; // its quote, first, then its repository
    const full = [line, repo ? repoLine(repo) : '', text].filter(Boolean).join('\n\n');
    if (text) sendingDrafts.set(key, text);
    try {
      // clear:true wipes the pane's composer first so this message submits on its own — never
      // merged with a half-typed draft the user left in the pane that yoicks can't see. Scope it
      // to Claude Code panes: Ctrl+U safely clears Claude's input box, but to another app it's a
      // raw control byte a full-screen / non-readline TUI could act on. Other panes just get
      // text+enter. enter:true then submits in the same request.
      const isClaude = findPane(paneId)?.pane?.agent?.name === 'claude';
      await (hl ? orchestratorPost(hl, 'send', { text: full, ...(sent.length ? { images: sent } : {}) }) : apiPost(inputUrl(paneId), { text: full, enter: true, ...(isClaude ? { clear: true } : {}) }));
      // sent: out of the field and the draft, but text typed mid-send is kept (afterSend); cut from the front, so the
      // caret stays where it is in what is left. A composer opened again meanwhile has a field of its own: that one too.
      const latest = sendingDrafts.get(key) === text;
      for (const f of new Set([t, inputs.get(key) ?? t])) {
        const left = afterSend(f.value, text, latest);
        if (left === null) continue;
        f.setRangeText('', 0, f.value.length - left.length, 'preserve');
        autoGrow(f);
      }
      const kept = text ? afterSend(getDraft(key), text, latest) : null;
      if (kept !== null) setDraft(key, kept);
      // sent: dropped, unless another was picked meanwhile (on show, the one shown: storage may have kept none)
      if (line && (t.isConnected ? shownQuote.current : getQuote(key)) === line) setQuote(key, '');
      if (repo && (t.isConnected ? shownRepo.current : getRepo(key)) === repo) setRepo(key, '');
      if (sent.length) setShown(shown.current.filter((i) => !sent.includes(i))); // and images added mid-send
      setSuggestions(paneId, []); // anything sent answers the reply they were for
      paneView?.echo();
    } catch (err) {
      if ((err as { code?: string }).code === 'question_pending') { // came first: the State shows it in a moment
        showToast('Not sent: a question came first', 'Answer it, or press Chat about this to write about it. Your message is kept.');
        return;
      }
      // the draft again, unless a newer one is stored (a later send's success left none); a composer
      // empty under its key (reopened, a Desk's after a Clear's new pane too) shows it
      if (text && !getDraft(key)) {
        setDraft(key, text);
        if (store.appState) pruneDrafts(store.appState); // not for a pane closed meanwhile: herdr reuses its id
      }
      const live = inputs.get(key);
      if (text && live && !live.value && getDraft(key) === text) {
        live.value = text;
        autoGrow(live);
      }
      showToast('Send failed', (err as Error).message);
    } finally {
      sendingImages.current = false;
      if (sendingDrafts.get(key) === text) sendingDrafts.delete(key);
    }
  };

  // A suggestion's tap: sent as written, after the quote and repository as any message is; the field, its draft and the
  // images stay as they are. Sent, the suggestions go; one at a time.
  const suggestions = useSuggestions(paneId);
  const [suggesting, setSuggesting] = useState(false);
  const sendSuggestion = async (text: string): Promise<void> => {
    if (!hl || suggesting || locked) return;
    const line = q?.line ?? '';
    setSuggesting(true);
    try {
      await orchestratorPost(hl, 'send', { text: [line, repo ? repoLine(repo) : '', text].filter(Boolean).join('\n\n') });
      setSuggestions(paneId, []);
      if (line && shownQuote.current === line) setQuote(key, '');
      if (repo && shownRepo.current === repo) setRepo(key, '');
      paneView?.echo();
    } catch (err) {
      if ((err as { code?: string }).code === 'question_pending') showToast('Not sent: a question came first', 'Answer it first.');
      else showToast('Send failed', (err as Error).message);
    } finally {
      setSuggesting(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    const key = e.nativeEvent; // React's event has no isComposing: an IME's confirming Enter must never send
    if (!enterSends(key, matchMedia(DESKTOP_QUERY).matches)) return;
    e.preventDefault();
    if (!key.repeat) void send(); // a held Enter sends once, not once per auto-repeat
  };

  // a pasted image (a screenshot) is attached; its file name, if the clipboard has one, isn't typed
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = [...e.clipboardData.files];
    if (!hl || !files.some((f) => f.type.startsWith('image/'))) return;
    e.preventDefault();
    void attach(files);
  };

  return (
    <>
      {hl && !locked && !working && suggestions.length > 0 && (
        <SuggestionBar list={suggestions} busy={suggesting} send={(s) => { void sendSuggestion(s); }} edit={(s) => addToDraft(key, s, true)} />
      )}
      {images.length > 0 && (
        <div id="input-images" className="flex gap-2 overflow-x-auto px-3 pt-2 lg:px-(--wide-gutter)">
          {images.map((a, i) => {
            const src = `data:${a.mediaType};base64,${a.data}`;
            return (
              <span key={i} className="relative shrink-0">
                <UnstyledButton aria-label="View image" onClick={() => previewImage(src, 'Attached image')}>
                  <Image src={src} alt="" h={56} w="auto" maw={96} fit="cover" radius={6} className="border border-(--color-border)" />
                </UnstyledButton>
                <CloseButton className="absolute -top-1.5 -right-1.5" size={22} radius="xl" variant="filled" bg="dark.6" c="dark.0"
                  aria-label="Remove image" onClick={() => setShown(shown.current.filter((x) => x !== a))} />
              </span>
            );
          })}
        </div>
      )}
      {q && (
        <Group id="composer-quote" data-quote-of={q.of} gap={8} wrap="nowrap" pt={8} className="px-3 lg:px-(--wide-gutter)">
          <div className="min-w-0 flex-1 border-l-3 border-(--color-accent) pl-2 text-(--color-text-dim)"><QuoteText q={q} head={QUOTING[q.of]} /></div>
          <CloseButton size={28} aria-label={q.of === 'todo' ? 'Cancel the question about the to-do' : q.of === 'agent' ? 'Cancel the question about the agent' : 'Cancel the reply'} onClick={() => setQuote(key, '')} />
        </Group>
      )}
      {repo && (
        <Group id="composer-repo" data-repo={repo} gap={8} wrap="nowrap" pt={8} className="px-3 lg:px-(--wide-gutter)">
          <div className="min-w-0 flex-1 border-l-3 border-(--color-accent) pl-2 text-(--color-text-dim)">
            <Text span display="block" fz={11} fw={700} opacity={0.8}>{`In ${baseName(repo)}`}</Text>
            <Text span display="block" fz={12} lh={1.35} truncate title={repo}>{repo}</Text>
          </div>
          <CloseButton size={28} aria-label="Let the orchestrator choose the repository" onClick={() => setRepo(key, '')} />
        </Group>
      )}
      {locked && (
        <Text id="composer-locked" fz={12} c="blocked" pt={8} className="px-3 lg:px-(--wide-gutter)">
          Answer the question above, press Chat about this to write about it, or Answer later to go on without it.
        </Text>
      )}
      <Group gap={6} wrap="nowrap" pt={8} pb={6} className="px-3 lg:px-(--wide-gutter)">
        {hl && (
          // the picker's input is hidden; picking the same file again works (reset after each pick)
          <FileButton resetRef={resetPicker} accept="image/*" multiple inputProps={{ id: 'input-image-picker' }}
            onChange={(files) => { void attach(files); resetPicker.current?.(); }}>
            {(props) => <ActionIcon {...props} id="btn-attach" variant="default" size="xl" radius={8} fz={20} disabled={locked} aria-label="Attach images">+</ActionIcon>}
          </FileButton>
        )}
        {hl && <RepoPicker name={hl} repo={repo} locked={locked} pick={(path) => { setRepo(key, path); input.current?.focus(); }} />}
        {/* Mantine's look, the composer's own text: 14px (iOS zooms in on focus, as before), at most 120px tall (autoGrow) */}
        <Textarea id="pane-input" ref={input} rows={1} placeholder={placeholder} disabled={locked} autoCorrect="off" autoCapitalize="off" spellCheck={false}
          className="flex-1" styles={{ input: { fontSize: 14, lineHeight: 1.4, maxHeight: 120, background: 'var(--color-bg)', paddingTop: 10, paddingBottom: 10 } }}
          onKeyDown={onKeyDown} onPaste={onPaste} onInput={(e) => { autoGrow(e.currentTarget); setDraft(key, e.currentTarget.value); }} />
        <Button id="btn-send-enter" miw={64} px={12} fz={13} disabled={preparing > 0 || locked} onClick={() => { void send(); }}>Send</Button>
      </Group>
    </>
  );
}

// a pencil: a suggestion's Edit first
const EDIT_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
  </svg>
);

/** Over a Desk's composer: what its latest reply suggests the user send next (rules.md's hidden block, transcript.ts's
 *  splitSuggestions), each a pill of two buttons: its words send it as written (`send`), the pencil puts it into the
 *  composer to change first, after any draft (`edit`). A row that scrolls sideways; off while one is being sent (`busy`). */
function SuggestionBar({ list, busy, send, edit }: { list: string[]; busy: boolean; send: (s: string) => void; edit: (s: string) => void }) {
  return (
    <div id="composer-suggestions" className="flex gap-2 overflow-x-auto px-3 pt-2 [scrollbar-width:none] lg:px-(--wide-gutter)">
      {list.map((s) => (
        <Button.Group key={s} className="shrink-0" data-suggestion={s}>
          <Button variant="outline" radius="xl" h={36} px={14} maw={280} fz={13} fw={500} disabled={busy} data-action="suggestion-send"
            onClick={() => send(s)}>{s}</Button>
          <Button variant="outline" radius="xl" h={36} w={36} px={0} disabled={busy} data-action="suggestion-edit"
            aria-label={`Edit before sending: ${s}`} onClick={() => edit(s)}>{EDIT_ICON}</Button>
        </Button.Group>
      ))}
    </div>
  );
}

// a folder: the composer's repository picker
const REPO_ICON = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </svg>
);

/** A path's last part: a repository's name. */
const baseName = (path: string): string => path.replace(/\/+$/, '').split('/').pop() || path;

/** A directory's path on one line, never wider than its box: from ~ under `home` (the bridge's; '' while unknown), and where it
 *  doesn't fit, cut in the middle (…) before its last part, which always shows (a repository's name). All of it on hover. */
export function PathText({ path, home }: { path: string; home: string }) {
  const shown = home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
  const last = shown.lastIndexOf('/') + 1;
  return (
    <span className="flex min-w-0" title={path} data-path={path}>
      <span className="min-w-0 truncate">{shown.slice(0, last)}</span>
      <span className="max-w-full shrink-0 truncate">{shown.slice(last)}</span>
    </span>
  );
}

/** Where Desk `name`'s agents are now, each once: their workspace's repository (a linked worktree's main checkout),
 *  else the directory each was started in. The repository picker offers them beside the Desk's own list. */
export function agentRepos(state: AppState | null, name: string): string[] {
  const agents = new Set(state?.orchestrators?.find((o) => o.name === name)?.agents ?? []);
  const out: string[] = [];
  for (const ws of state?.workspaces ?? []) {
    for (const p of (ws.tabs ?? []).flatMap((t) => t.panes ?? [])) {
      const dir = agents.has(p.paneId) ? ws.worktree?.repoRoot ?? p.launchCwd ?? p.cwd : null;
      if (dir && !out.includes(dir)) out.push(dir);
    }
  }
  return out;
}

/** Beside a Desk's +: the repository its next message is about (`repo`; '' = none, its orchestrator chooses), picked
 *  from the Desk's own list (config.json's `repos`, read each time it opens: Settings' Desks edits it) or where its
 *  agents are now. A Mantine Menu, each item a touch's height. Only offered, never checked: a repository of another
 *  account is refused by the orchestrator's tools, as any directory is. */
function RepoPicker({ name, repo, locked, pick }: { name: string; repo: string; locked: boolean; pick: (path: string) => void }) {
  const state = useAppState();
  const [own, setOwn] = useState<string[] | null>(null); // null: not read yet
  const [home, setHome] = useState(''); // the bridge's home dir (its paths show from ~), once read
  const [failed, setFailed] = useState(false);
  const read = (): void => {
    setFailed(false);
    apiGet<ConfigResponse>('/api/config').then((c) => {
      setOwn(c.orchestrators.find((o) => o.name === name)?.repos ?? []);
      setHome(c.home);
    }, () => setFailed(true));
  };
  const agents = agentRepos(state, name).filter((p) => !own?.includes(p));
  const item = (path: string, title: string, sub?: string) => (
    // its label may shrink (min-w-0): a long name or path is cut, never the menu scrolled sideways
    <Menu.Item key={path || 'any'} className="min-h-11" classNames={{ itemLabel: 'min-w-0' }} data-repo={path} onClick={() => pick(path)}
      rightSection={path === repo ? <Text span c="accent" aria-label="picked">✓</Text> : null}>
      <Text fz={14} truncate title={title}>{title}</Text>
      {sub && <Text fz={12} c="dimmed" component="div"><PathText path={sub} home={home} /></Text>}
    </Menu.Item>
  );
  return (
    <Menu id="btn-repo" position="top-start" width={300} onOpen={read} disabled={locked}>
      <Menu.Target>
        <ActionIcon variant={repo ? 'light' : 'default'} size="xl" radius={8} disabled={locked}
          aria-label={repo ? `Repository: ${baseName(repo)}` : 'Pick a repository'}>{REPO_ICON}</ActionIcon>
      </Menu.Target>
      <Menu.Dropdown data-repo-picker className="max-h-[60dvh] overflow-x-hidden overflow-y-auto">
        <Menu.Label>Repository for the next message</Menu.Label>
        {item('', 'Any: the orchestrator chooses')}
        {own ? own.map((p) => item(p, baseName(p), p)) : <Menu.Item disabled>{failed ? 'Could not read its list' : 'Reading its list…'}</Menu.Item>}
        {agents.length > 0 && <><Menu.Label>Where its agents are</Menu.Label>{agents.map((p) => item(p, baseName(p), p))}</>}
        <Menu.Divider />
        <Menu.Item className="min-h-11" data-action="repos-edit" onClick={() => openSettings(name, 'repos')}>Edit this Desk's repositories…</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

// The title: the pane's agent and where it is, or for a Desk the orchestrator and what it's up to.
// A pane gone from the State keeps its last title (a Desk holds through its orchestrator's replacement).
export function PaneTitle({ paneId, desk }: { paneId: string; desk: boolean }) {
  const state = useAppState();
  const last = useRef<ReactNode>(null);
  const found = findPane(paneId);
  if (found || last.current === null) {
    if (desk) {
      const st = found?.pane?.agent?.status ?? '';
      const sub = st === 'working' ? 'working…' : st === 'blocked' ? 'needs you' : 'ready';
      last.current = <>{orchestratorLabel(orchestratorOfPane(state, paneId))}<Subtitle className="desk-state" c={st === 'working' || st === 'blocked' ? st : undefined}>{`· ${sub}`}</Subtitle></>;
    } else {
      const name = found?.pane?.agent?.herdrName || found?.pane?.agent?.displayName || found?.pane?.agent?.name || found?.pane?.title || paneId;
      // the name and (dim) its model when known (short: it fits a phone's), then where it is: the tab, unless the name
      // already says it (agent start labels the tab by the name); under them, small, what it is for, as its orchestrator
      // said (one line, all of it on hover)
      const purpose = state?.purposes?.[paneId];
      const model = state?.models?.[paneId];
      const where = [model ? modelLabel(model) : '',
        !found ? '' : found.tab.label && found.tab.label !== name ? `${found.ws.label} / ${found.tab.label}` : found.ws.label].filter(Boolean).join(' · ');
      const head = <>{name}{where ? <Subtitle>{`· ${where}`}</Subtitle> : null}</>;
      last.current = !purpose ? head : <>
        <div className="truncate">{head}</div>
        <Text className="title-purpose" fz={12} fw={400} lh={1.3} c="dimmed" truncate title={purpose}>{purpose}</Text>
      </>;
    }
  }
  return last.current;
}

// a pane's terminal ⇄ chat (Chat | Term, the one on show marked: each segment's label carries data-mode), hidden
// until it has a transcript. A Desk has no terminal.
export function ViewToggle({ paneId }: { paneId: string }) {
  const { shown, mode } = useToggle(paneId);
  const hidden = shown ? undefined : { display: 'none' };
  return (
    <SegmentedControl id="btn-view-toggle" size="xs" radius="xl" style={hidden} value={mode ?? 'chat'}
      data={[{ value: 'chat', label: <span data-mode="chat">Chat</span> }, { value: 'terminal', label: <span data-mode="terminal">Term</span> }]}
      onChange={(m) => paneView?.setMode(m as Mode, true)} />
  );
}

// the dim part of a title: where the pane is, or what the Desk is up to (`c`: its status's color)
const Subtitle = ({ className = '', c, children }: { className?: string; c?: string; children: string }) => (
  <Text span className={`topbar-subtitle ${className}`} fz={12} fw={400} ml={6} c={c ?? 'dimmed'}>{children}</Text>
);

export interface AgentActions { rename: () => void; clear: () => void; stop: () => void; openInHerdr: () => void }

/** Whether ⋮'s menu is open: the drawer's Escape closes the drawer only while it isn't (ui/AgentDrawer.tsx). */
export let agentMenuOpen = false;

/** A pane's ⋮: Mantine's menu under it (closes on a pick, a tap outside or Escape). Each item
 *  44px tall, the app's touch target. Any Escape while it is open closes it: Mantine's own handler is the
 *  dropdown's, and its focus moves in only a moment after it opens (a timer), so an Escape from ⋮ before that
 *  closed nothing, the menu staying and, with a menu open, the drawer too. `wide` (a PC) adds Open in herdr first:
 *  from a phone it would switch the PC's screen out of sight. */
export function AgentMenu({ actions, paneId, wide = false }: { actions: AgentActions; paneId?: string; wide?: boolean }) {
  const [opened, setOpened] = useState(false);
  const state = useAppState();
  const review = paneId ? runningReview(state, { paneId }) : null;
  useLayoutEffect(() => { // as it commits: no Escape meanwhile finds the menu shown and the drawer not told
    agentMenuOpen = opened;
    if (!opened) return;
    const onKey = (e: globalThis.KeyboardEvent): void => { if (e.key === 'Escape' && !e.isComposing) setOpened(false); };
    addEventListener('keydown', onKey, true);
    return () => { agentMenuOpen = false; removeEventListener('keydown', onKey, true); };
  }, [opened]);
  return (
    <Menu id="btn-agent-menu" position="bottom-end" width={220} radius="md" opened={opened} onChange={setOpened}>
      <Menu.Target><TopbarIcon label="Agent actions">&#8942;</TopbarIcon></Menu.Target>
      <Menu.Dropdown>
        {wide && <Menu.Item id="am-herdr" className="min-h-11" fz="md" onClick={actions.openInHerdr}>Open in herdr</Menu.Item>}
        {paneId && (review || canReview(state, paneId)) && <Menu.Item id="am-review" className="min-h-11" fz="md" onClick={() => { void openReview({ paneId }); }}>{review ? 'Open review' : 'Review diff'}</Menu.Item>}
        {review && <Menu.Item id="am-review-stop" className="min-h-11" fz="md" onClick={() => { void stopReview(review.id); }}>Stop review</Menu.Item>}
        <Menu.Item id="am-rename" className="min-h-11" fz="md" onClick={actions.rename}>Rename…</Menu.Item>
        <Menu.Item id="am-clear" className="min-h-11" fz="md" onClick={actions.clear}>Clear (fresh session)…</Menu.Item>
        <Menu.Item id="am-stop" className="min-h-11" fz="md" color="var(--color-blocked)" onClick={actions.stop}>Stop agent…</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

/** A running Desk's topbar. On a phone the switcher between the Desks (two or more), else the orchestrator, and
 *  Settings (its agents' counts, the way to its list, the view toggle and its ⋮ (Compact, Clear, Stop) are on its
 *  status bar). On a PC the Desk's header: its name and status, then its tools (`actions`: its ⋮'s). A pane's header
 *  is its drawer's (ui/AgentDrawer.tsx). */
export const deskTopbar = (paneId: string, name: string, actions?: DeskActions): Topbar => ({
  title: <DeskTopTitle name={name} own={<PaneTitle paneId={paneId} desk />} />,
  right: <DeskTopRight name={name} actions={actions} />,
});

// ── A stopped orchestrator's Desk ─────────────────────────────────────────────

function StoppedTitle({ name }: { name: string }) {
  const o = useAppState()?.orchestrators?.find((x) => x.name === name);
  return <>{orchestratorLabel(o)}<Subtitle className="desk-state">· stopped</Subtitle></>;
}

export const stoppedDeskTopbar = (name: string): Topbar => ({
  title: <DeskTopTitle name={name} own={<StoppedTitle name={name} />} />,
  right: <DeskTopRight name={name} />,
});

/** What a Desk is, in a line: for someone who has none yet, or one that has never run. */
const DESK_IS = 'A Desk is an orchestrator: a Claude Code session you talk to here, which hands the work to coding agents in herdr and reports back.';

/** The screen for a State with no Desk at all: what one is, and Add a Desk (ui/DeskSettings.tsx's sheet for one more;
 *  the bridge takes it up when it restarts, which that sheet offers). Today's bridge always has one (`default`, with
 *  none configured), so this is for a bridge that doesn't: no spinner that never ends. */
export function NoDesks() {
  return (
    <Stack id="screen-no-desks" flex={1} align="center" justify="center" gap={12} px={24} py={24}>
      <Text fz={18} fw={600}>No Desks yet</Text>
      <Text c="dimmed" ta="center" maw={440}>{DESK_IS}</Text>
      <Button id="btn-desk-add-first" px={28} mt={4} onClick={addDesk}>Add a Desk</Button>
    </Stack>
  );
}

/** Its topbar: the app's name, and Settings in reach on a phone (a PC's is in the rail). */
export const noDesksTopbar = (): Topbar => ({ title: 'Yoicks', right: <SettingsButton /> });

/** #/desk/<name> while that orchestrator isn't running: its account's agents and Start (a headless
 *  one's warnings too, with `clear`; on a PC from PANEL_QUERY its panel beside it). Once the State shows it running, the shell (ui/App.tsx) opens
 *  its running Desk in place of this. One that has never finished a turn (a first open of the app: the bridge's `default`;
 *  or a Desk just added) says what a Desk is, under that. */
export function StoppedDesk({ name, clear }: { name: string; clear?: () => void }) {
  const state = useAppState();
  const [busy, setBusy] = useState(false);
  const panel = usePanel(); // a PC's, from PANEL_QUERY: its agents and what waits there, beside it
  const start = async (): Promise<void> => {
    setBusy(true); // until the State shows it running
    try {
      await orchestratorPost(name, 'start');
    } catch (err) {
      setBusy(false);
      showToast('Could not start the orchestrator', (err as Error).message);
    }
  };
  return (<>
    <div id="screen-desk-stopped" className="screen-desk" style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
      <DeskStatus name={name} state={state} clear={clear} />
      <Stack flex={1} align="center" justify="center" gap={12} px={16} py={24}>
        <Text c="dimmed">{`${orchestratorLabel(state?.orchestrators?.find((o) => o.name === name))} is not running.`}</Text>
        {state?.orchestrators?.find((o) => o.name === name)?.headless.completionSeq === 0
          && <Text id="desk-what" c="dimmed" fz={13} ta="center" maw={440}>{DESK_IS}</Text>}
        <Button id="btn-desk-start" px={28} disabled={busy} onClick={() => { void start(); }}>{busy ? 'Starting…' : 'Start'}</Button>
      </Stack>
    </div>
    {panel && <DeskPanel name={name} />}
  </>);
}
