/**
 * shots.tsx — the PR screenshots' components (`node tools/e2e.ts shots`), each drawn alone: only in a build for them
 * (`vite build --mode shots`: main.tsx), never in the app's. #/shot/<name> draws that shot's component on the fixture's
 * State (the stand-in's /api/state, tools/shots-fixture.ts) at the page's top left, in a box of a fixed width (a phone's:
 * the viewport's; a PC's: `pc`), does its `act` (a tap that opens its menu…) and says how that went on <body data-shot>:
 * `ready`, `unknown` (no such shot) or `failed` (logged). e2e.ts then shoots [data-shot-clip] (the box, or the shot's
 * `clip`) and any dropdown open over it (a menu's, a popover's). Nothing of the app's layout is drawn around it (no
 * topbar, rail or screen), so a change to that layout changes none of these: it shows in the fixture's few full
 * screens (`scenes`) alone. And the data is the fixture's, the same for both builds compared: only the code differs.
 *
 * #/shot lists them, a catalog to look through (`node tools/e2e.ts shots --serve DIR`); its <body data-shot="index">
 * gives e2e.ts the list (`window.shotList`).
 *
 * A new component shot: one entry in `shots`. No Tailwind class here (app.css leaves this file out of its sources, so
 * the app's CSS is the same in both kinds of build): inline styles.
 */
import { MantineProvider } from '@mantine/core';
import { useEffect, useRef, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { setFolded } from './activity.ts';
import { ansiToHtml } from './ansi.ts';
import { apiGet, loadToken, setToken } from './api.ts';
import { DESKTOP_QUERY } from './composer-keys.ts';
import { draftKey, setDraft, setQuote, setRepo, threadDraftKey } from './drafts.ts';
import { parsePrompt, promptIdentity, stripAnsi } from './prompt.ts';
import { deskThreads, openThread, setAppState, setDeskChat, setThreadsCollapsed, setTopic, STORAGE_DESK, store } from './store.ts';
import { LONG_PRESS } from './swipe.ts';
import { createTerminal } from './terminal.ts';
import { theme, WIDE_QUERY } from './theme.ts';
import { agentQuote, COMPACTION, conversationItems, isInterrupt, parseQuote, quoteLine, repoLine, splitThread, type TimelineItem } from './transcript.ts';
import type { AppState, HeadlessCompaction, HeadlessOutgoing, OrchestratorView, ReadResponse, TranscriptResponse } from './types.ts';
import { ActivityList } from './ui/Activity.tsx';
import { AgentDrawer } from './ui/AgentDrawer.tsx';
import { createChatLog } from './ui/ChatLog.tsx';
import { AgentRow, agentCards } from './ui/Dashboard.tsx';
import { DeskDrawer, openDeskDrawer } from './ui/DeskDrawer.tsx';
import { DeskPanel } from './ui/DeskPanel.tsx';
import { DeskStatus, deskTopbar, InputBar, NoDesks, setSuggestions, StoppedDesk, stoppedDeskTopbar } from './ui/Pane.tsx';
import { HeadlessQuestions, PromptPanel } from './ui/PromptPanel.tsx';
import { openRules, RulesSheet } from './ui/Rules.tsx';
import { openSchedules, SchedulesSheet } from './ui/Schedules.tsx';
import { showTopicList, TopicBar, TopicSheet, TopicsMenu } from './ui/Topics.tsx';
import { Settings } from './ui/Settings.tsx';
import { SettingsSheet } from './ui/SettingsSheet.tsx';
import { Sidebar } from './ui/Sidebar.tsx';
import { ThreadPane } from './ui/Thread.tsx';
import { Todos } from './ui/Todos.tsx';
import { Token } from './ui/Token.tsx';
import type { Topbar } from './ui/App.tsx';

/** e2e.ts's sizes: a phone (390px), a PC (1280px), the narrowest phone (320px). */
type Size = 'phone' | 'pc' | 'narrow-phone';

interface Shot {
  /** <name>-<size> is the shot's name ([a-z0-9-]) */
  name: string;
  /** the sizes it is shot at, a phone alone by default: a PC too where it differs there (a branch on useWide, a lg:
   *  class past the gutter) */
  sizes?: Size[];
  /** its box's width on a PC, where it sits there (CSS px): by default a Desk's chat column beside the sidebar */
  pc?: number;
  /** a height for the box (a column then), for what fills one (flex: 1): by default as tall as what it draws */
  height?: number;
  /** the box's padding (CSS px), as what it sits in has: a list's rows, a popover's */
  pad?: number;
  /** the State it is drawn on: the fixture's, or made from it */
  state?: (s: AppState) => AppState;
  /** before it is drawn, what the user did (a draft typed, a quote picked, a sheet opened) */
  before?: () => void;
  draw: () => ReactNode | Promise<ReactNode>;
  /** once drawn: taps (a menu opened), and waits for what it shows */
  act?: () => Promise<unknown>;
  /** what is shot, when not the whole box: a part of it, or what it opened outside it (a sheet, in #modal-root) */
  clip?: () => Element | null | undefined;
}

const PC_COLUMN = 712; // a Desk's chat column on a PC 1080px wide: the sidebar's 368px (the rail and the Desk's column) beside it

// ── the fixture's data, as the app reads it ──

const transcript = async (paneId: string): Promise<TimelineItem[]> =>
  (await apiGet<TranscriptResponse>(`/api/panes/${encodeURIComponent(paneId)}/transcript`)).items ?? [];
const desk = (name: string): OrchestratorView => store.appState!.orchestrators.find((o) => o.name === name)!;
const card = (paneId: string) => agentCards(store.appState).find((c) => c.pane.paneId === paneId)!;
/** `s` with orchestrator `name` changed by `f` */
const withDesk = (s: AppState, name: string, f: (o: OrchestratorView) => OrchestratorView): AppState =>
  ({ ...s, orchestrators: s.orchestrators.map((o) => (o.name === name ? f(o) : o)) });
/** the work Desk's question put off (its Answer later): nothing open */
/** a review in crit running on p2 and on personal's PR to-do item, and one of personal's finished that no one could take */
const reviewing = (s: AppState): AppState => ({ ...s, critReviews: [
  { id: '0a1b2c3d4e5f6071', paneId: 'p2', url: null, desk: 'personal', undelivered: null },
  { id: '1b2c3d4e5f607182', paneId: null, url: 'https://github.com/o/herdr-yoicks/pull/119', desk: 'personal', undelivered: null },
  { id: '2c3d4e5f60718293', paneId: 'p9', url: null, desk: 'personal',
    undelivered: 'My review of the changes in /home/u/src/app-wt-fix in crit (yoicks sent it at Finish Review): 2 comments.\n- (overall): Looks good once the test covers the empty case.\n- src/parse.ts:42-45: This returns early before the cache is set.' }] });
const putOff = (s: AppState): AppState => withDesk(s, 'work', (o) => ({ ...o, headless: { ...o.headless, status: 'idle', pending: null, deferred: [o.headless.pending!] } }));
/** the most a question's steps get: AskUserQuestion's four questions, each header at its twelve characters, full-width */
const LONG = ['マージする順番を決めたい', 'マージの前に通すチェック', 'デプロイを行うタイミング', 'リリースノートに書く内容'];
const choice = (question: string, header: string, a: string, b: string, multiSelect = false) =>
  ({ question, header, multiSelect, options: [{ label: a, description: '' }, { label: b, description: '' }] });
const long = (s: AppState): AppState => withDesk(s, 'work', (o) => ({ ...o, headless: { ...o.headless, pending: { id: 'q2', questions: [
  choice('どの PR を先にマージしますか?', LONG[0], '#112', 'PR3'), choice('マージの前に何を通しますか?', LONG[1], 'CI', 'スクリーンショット', true),
  choice('いつデプロイしますか?', LONG[2], 'すぐに', 'あとで'), choice('リリースノートに何を書きますか?', LONG[3], '変更点のみ', '背景も')] } } }));
/** work's question put off, its orchestrator at work, and a reply in flaky-test's thread waiting for it (its outbox's) */
const replying = (s: AppState): AppState => withDesk(putOff(s), 'work', (o) => ({ ...o, headless: { ...o.headless, status: 'working', outbox: [{
  id: '1e2d3c4b-5a69-4877-8665-5443322110ff', images: 0, at: Date.now(), state: 'queued',
  text: `${agentQuote({ name: 'flaky-test', purpose: s.purposes?.p2 ?? null, paneId: 'p2', status: 'working' })}\n\nOnce the fix is in, run the reconnect test 50 times.` }] } }));
/** work's chat on show, its flaky-test's thread open beside it at its item `at` (null: its end) */
async function thread(at: (list: TimelineItem[]) => number | null): Promise<ReactNode> {
  setDeskChat({}, { desk: 'work', items: conversationItems(await transcript('hl:work')) });
  openThread('work', 'flaky-test', at(deskThreads()!.threads.get('flaky-test')!));
  return <ThreadPane desk="work" covered={false} />;
}
/** work's chat on show with topics at their longest (the fixture's long-topics), LONG_TOPIC its first */
const longTopics = async (): Promise<void> => setDeskChat({}, { desk: 'work', items: conversationItems(await transcript('long-topics')) });
const LONG_TOPIC = 'config-loader-rewrite-with-every-old-format-test';
/** a Recent activity row reporting that post (its chip, LONG_TOPIC, on hover) */
const LONG_ACTIVITY = { more: false, failed: false, mark: null, events: [{ id: 1, at: Date.now() - 29 * 60_000, kind: 'report' as const, agent: 'loader-migration-for-formats-1-4',
  text: 'PR #412 moves /home/u/src/app/internal/config/loader_migration_compatibility_layer_for_every_older_format.go behind a flag, the tests of every older format pass, and the docs page waits for a review',
  topic: LONG_TOPIC, url: null, detail: null, due: null, count: 1, since: null, notice: null, toolUse: null }] };
/** personal's chat on show: its Recent activity's rows take it to their posts */
const personalChat = async (): Promise<void> => setDeskChat({}, { desk: 'personal', items: conversationItems(await transcript('hl:personal')) });
/** beside it, its right pane where no thread is open */
async function activity(): Promise<ReactNode> {
  await personalChat();
  return <ThreadPane desk="personal" covered={false} />;
}
/** a first open of the app: nothing configured, so the bridge's one Desk, `default`, which has never run; no agents yet */
const firstRun = (s: AppState): AppState => ({ ...s, workspaces: [], purposes: {}, models: {}, configStale: [], orchestrators: [{ name: 'default', label: '', paneId: null, agents: [], todos: [], schedules: [], activity: { last: 0, seen: 0, seenAt: null },
  headless: { ...s.orchestrators.find((o) => o.name === 'side')!.headless, completionSeq: 0 } }] });

// ── what a shot does once drawn ──

const $ = <T extends Element = HTMLElement>(sel: string): T | null => document.querySelector<T>(sel);
/** what `get` gives, once it gives something (a few seconds at most) */
async function until<T>(get: () => T | null | undefined | false, what: string): Promise<T> {
  for (const t0 = performance.now(); ; await new Promise((r) => setTimeout(r, 20))) {
    const v = get();
    if (v) return v;
    if (performance.now() - t0 > 8000) throw new Error(`shots: no ${what}`);
  }
}
const shown = (sel: string): Promise<HTMLElement> => until(() => $(sel), sel);
/** a tap on `sel`, then `then` shows */
async function tap(sel: string, then: string): Promise<void> {
  (await shown(sel)).click();
  await shown(then);
}
const blur = (): void => (document.activeElement as HTMLElement | null)?.blur();
/** a finger on `el` (a function sending `type` at `dx` px across from its middle as it is now: as it went down) */
function finger(el: HTMLElement): (type: string, dx?: number) => void {
  const r = el.getBoundingClientRect();
  return (type, dx = 0) => {
    const t = new Touch({ identifier: 1, target: el, clientX: r.left + r.width / 2 + dx, clientY: r.top + r.height / 2 });
    el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t], changedTouches: [t] }));
  };
}
/** `sel` swiped across by `part` of its width (left negative), in four moves, then lifted (`lift`) or held */
async function swipe(sel: string, part: number, lift: boolean): Promise<void> {
  const el = await shown(sel);
  const send = finger(el), w = el.getBoundingClientRect().width;
  send('touchstart');
  for (let i = 1; i <= 4; i++) send('touchmove', (part * w * i) / 4);
  if (lift) send('touchend', part * w);
}
/** `sel` pressed long: held past swipe.ts's LONG_PRESS, then lifted */
async function press(sel: string): Promise<void> {
  const send = finger(await shown(sel));
  send('touchstart');
  await new Promise((r) => setTimeout(r, LONG_PRESS + 100));
  send('touchend');
}
const noop = (): void => {};
/** a blocked agent's row once its screen is read: the fixture's p1 (review), on a question */
const ASKED = '[data-row-prompt="p1"]';
/** the same under review's notice in personal's chat, and that notice */
const CHAT_ASKED = '[data-chat-prompt="review"]';
const blockedNotice = (items: TimelineItem[]): TimelineItem[] => items.filter((it) => it.kind === 'user' && it.text === '[yoicks] review: working → blocked');
/** `text` typed into the field `sel`, as a keyboard does (React's onChange hears it) */
function typeIn(sel: string, text: string): void {
  const t = $<HTMLTextAreaElement>(sel)!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(t, text);
  t.dispatchEvent(new Event('input', { bubbles: true }));
}
const frame = (): Promise<unknown> => new Promise((r) => requestAnimationFrame(r));
/** review's card (CHAT_ASKED) opened, and taken on to its question `step` (3: its review), each on the way answered: Tests
 *  Yes; Checks Types and Screens ticked, something typed; Comment's Inline picked, its preview shown, notes on it */
async function answer(step: number): Promise<void> {
  const at = (n: number) => until(() => $(`${CHAT_ASKED} [data-card-steps] input[value="${n}"]:checked`), `its step ${n}`);
  const opt = async (i: number) => { (await shown(`${CHAT_ASKED} .ask-opt`)).parentElement!.querySelectorAll<HTMLElement>('.ask-opt')[i].click(); await frame(); };
  await tap(`${CHAT_ASKED} [data-action=question-open]`, `${CHAT_ASKED} [data-card-steps]`);
  blur();
  if (step < 1) return;
  await opt(0);
  await at(1);
  await opt(0);
  await opt(1);
  await tap(`${CHAT_ASKED} [data-action=question-own]`, `${CHAT_ASKED} textarea`);
  typeIn(`${CHAT_ASKED} textarea`, 'And the empty list');
  blur();
  if (step < 2) return;
  $(`${CHAT_ASKED} [data-action=question-next]`)!.click();
  await at(2);
  await opt(1);
  await shown(`${CHAT_ASKED} [data-preview]`);
  typeIn(`${CHAT_ASKED} textarea`, 'Only the findings');
  blur();
  if (step < 3) return;
  $(`${CHAT_ASKED} [data-action=question-next]`)!.click();
  await shown(`${CHAT_ASKED} [data-review]`);
}
/** flaky-test (p2) blocked: on a permission, its screen (the fixture's) */
const permission = (s: AppState): AppState => ({ ...s, workspaces: s.workspaces.map((w) => ({ ...w, tabs: w.tabs.map((t) => ({ ...t,
  panes: t.panes.map((p) => (p.paneId === 'p2' ? { ...p, agent: { ...p.agent!, status: 'blocked' } } : p)) })) })) });
const deskActions = { clear: noop, stop: noop, reload: noop };
/** an orchestrator's message leaving the user a pick (Add to to-do's shots) */
const OPTIONS = 'Two ways to go:\n\n1. Merge #7 now, and fix the docs in a follow-up\n2. Wait for the review of #8 first';
/** a schedule's wake-up, as the bridge writes it (schedule.go's scheduleMessage), its instruction of three lines */
const WAKE = [
  '[yoicks] schedule "Review requests" at 2026-11-30 10:05 UTC: its check found 1 new line', '[yoicks] > https://github.com/o/r/pull/12',
  "[yoicks] the user's instruction for it: Start a reviewer for each of these PRs in its repository.", '[yoicks] |',
  "[yoicks] | Don't post on GitHub: tell me the findings, three lines per PR.",
].join('\n');
/** a Desk's question panel shows the question with this header */
const asks = (header: string): boolean => !!$('#headless-prompt .chat-prompt-head')?.textContent?.includes(header);

// ── what a shot draws its component in ──

/** a chat log's items, as pane-view.ts has its engine draw them (`desk`: a Desk's, with its Reply and times; `typing`: its
 *  orchestrator at work) */
function Chat({ items, desk: isDesk = false, outbox = [], typing = null, compactions = [], threads }:
  { items: TimelineItem[]; desk?: boolean; outbox?: HeadlessOutgoing[]; typing?: string | null; compactions?: HeadlessCompaction[]; threads?: string }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const log = createChatLog(el.current!, { desk: isDesk, reply: isDesk ? noop : undefined, todo: isDesk ? noop : undefined, undelivered: isDesk ? noop : undefined, interrupt: isDesk ? noop : undefined, threads });
    log.reset(items);
    log.outbox(outbox);
    log.compactions(compactions);
    log.typing(typing);
    return () => log.destroy();
  }, []);
  return <div ref={el} className="chat-log" data-chat="" />;
}
const chat = async (paneId: string, pick: (items: TimelineItem[]) => TimelineItem[]): Promise<ReactNode> => <Chat items={pick(await transcript(paneId))} />;
/** a Desk's chat: its dialogue (conversationItems), as the Desk shows it */
const deskChat = async (paneId: string, pick: (items: TimelineItem[]) => TimelineItem[] = (x) => x): Promise<ReactNode> =>
  <Chat desk items={pick(conversationItems(await transcript(paneId)))} />;
const kind = (k: TimelineItem['kind'], f: (it: TimelineItem) => boolean = () => true) => (items: TimelineItem[]) => items.filter((it) => it.kind === k && f(it)).slice(0, 1);

/** a topbar's content (a screen's Topbar) in the shell's bar, as App.tsx draws it; a phone's has the connection's dot */
const bar = (t: Topbar): ReactNode => (
  <header className="topbar">
    <div>{t.left}</div>
    <div className="topbar-title">{t.title}</div>
    {!matchMedia(WIDE_QUERY).matches && <div className="conn-dot connected" />}
    <div id="topbar-right">{t.right}</div>
  </header>
);

/** a pane's terminal, as its view draws it (terminal.ts) */
function Terminal({ paneId }: { paneId: string }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const term = createTerminal(el.current!, { paneId });
    void apiGet<ReadResponse>(`/api/panes/${encodeURIComponent(paneId)}/read?format=ansi`).then((r) => term.render(r.ansi ?? ''));
    return () => term.destroy();
  }, []);
  return <div ref={el} className="terminal-output" />;
}

/** Settings, as the app draws it (in its sheet, `sheet`), on the Desk on screen: the one last opened (`onDesk`), else the first running */
const settings = (): ReactNode => <Settings onSignedOut={noop} />;
const settingsSheet = (): ReactNode => <SettingsSheet open><Settings onSignedOut={noop} /></SettingsSheet>;
const onDesk = (name: string) => (): void => localStorage.setItem(STORAGE_DESK, name);
/** Settings' General part */
const general = (): Promise<void> => tap('[data-part=general]', '#config-note');

/** a Settings section, by its title */
const section = (title: string) => (): Element | undefined =>
  [...document.querySelectorAll('.settings-section')].find((e) => e.firstElementChild?.textContent === title);

/** a check written as a script (made up) */
const CHECK_SCRIPT = `#!/usr/bin/env python3
import json, subprocess

out = subprocess.run(["gh", "search", "prs", "--review-requested=@me", "--state=open", "--json", "url,title"], capture_output=True, text=True, check=True)
for pr in json.loads(out.stdout):
    print(pr["url"], pr["title"])
`;

// ── the shots ──

const shots: Shot[] = [
  // a pane's chat: each kind of item (p5 has every one)
  { name: 'chat-user', draw: () => chat('p5', kind('user')) },
  { name: 'chat-thinking', draw: () => chat('p5', kind('thinking')) },
  { name: 'chat-markdown', draw: () => chat('p5', kind('assistant', (it) => !it.sidechain)) },
  { name: 'chat-tool', draw: () => chat('p5', (items) => items.filter((it) => (it.kind === 'tool_use' && it.id === 't1') || (it.kind === 'tool_result' && it.forId === 't1'))) },
  { name: 'chat-result-error', draw: () => chat('p5', kind('tool_result', (it) => it.kind === 'tool_result' && it.isError)) },
  { name: 'chat-todos', draw: () => chat('p5', kind('tool_use', (it) => it.kind === 'tool_use' && it.name === 'TodoWrite')) },
  { name: 'chat-ask', draw: () => chat('p5', kind('tool_use', (it) => it.kind === 'tool_use' && it.name === 'AskUserQuestion')) },
  { name: 'chat-sidechain', draw: () => chat('p5', kind('assistant', (it) => it.sidechain)) },
  // a Desk's chat: a conversation (its bubbles and times, [yoicks] notices with a worker's name, a message of two posts)
  { name: 'chat-home', draw: () => deskChat('hl:work') },
  // the same on a PC collapsing its workers' threads: a line per worker event (a start, a post's summary) with what its thread
  // has after it; a post about several workers in full
  { name: 'chat-summary', sizes: ['pc'], before: () => setThreadsCollapsed(true), draw: async () => <Chat desk threads="work" items={conversationItems(await transcript('hl:work'))} /> },
  // the same filtered to a topic (a post's chip: work's flaky-test, its thread tags' worker): the bar over it, the topic's items, a
  // line for each run of the rest; and a PC's Topics ▾ open on its topics
  { name: 'chat-topic', sizes: ['phone', 'pc'], before: () => setTopic('work', 'flaky-test'), act: () => shown('[data-topic-bar]'),
    draw: async () => <><TopicBar desk="work" /><Chat desk threads="work" items={conversationItems(await transcript('hl:work'))} /></> },
  { name: 'topics-menu', sizes: ['pc'], pc: 420, act: () => tap('[data-action=topics]', '[data-topics]'),
    draw: async () => <><TopicsMenu desk="work" /><div style={{ display: 'none' }}><Chat desk threads="work" items={conversationItems(await transcript('hl:work'))} /></div></> },
  // the same at their longest (the fixture's long-topics): each cut short or wrapped within its box, never past it: the bar
  // and a post's head (a PC's in the chat's narrowest column, both panels beside it widened: style.css), the menu, a phone's
  // sheet, and a Recent activity row's chip (shown as on hover)
  { name: 'topic-long', sizes: ['narrow-phone', 'phone', 'pc'], pc: 336, before: () => setTopic('work', LONG_TOPIC), act: () => shown('[data-topic-bar]'),
    draw: async () => <><TopicBar desk="work" /><Chat desk threads="work" items={conversationItems(await transcript('long-topics'))} /></> },
  { name: 'topics-menu-long', sizes: ['pc'], pc: 420, act: () => tap('[data-action=topics]', '[data-topics]'),
    draw: async () => { await longTopics(); return <TopicsMenu desk="work" />; } },
  { name: 'topics-sheet-long', sizes: ['narrow-phone', 'phone'], before: () => { setTopic('work', LONG_TOPIC); showTopicList(true); },
    draw: async () => { await longTopics(); return <TopicSheet desk="work" />; }, act: () => shown('[data-topic-sheet]'), clip: () => $('.row-sheet-content') },
  { name: 'activity-topic-long', sizes: ['pc'], pc: 392, act: async () => { (await shown('[data-activity="1"]')).focus(); await frame(); },
    draw: async () => { await longTopics(); return <ActivityList desk="work" act={LONG_ACTIVITY} from={{ id: 0, at: null }} />; } },
  // a worker's thread beside its Desk's chat (a PC's; a phone's: a sheet over it, the whole screen, ← at its top): work's
  // flaky-test, opened at its post's summary as its "N replies" opens it (outlined): its start, its notices, the post, and a
  // post about it and another worker pointing at the chat; under them its composer (work's question put off: nothing locks
  // it), its line saying where a message goes
  { name: 'thread', sizes: ['phone', 'pc'], pc: 440, height: 720, state: putOff,
    draw: () => thread((list) => list.findIndex((it) => it.kind === 'assistant' && !!splitThread(it.text).summary)), act: () => shown('#thread-pane [data-at]'),
    clip: () => $('.thread-sheet') ?? $('#shot') },
  // replying in it, at its end: a reply sent mid-turn waiting there, another typed, Also show in the Desk chat ticked
  { name: 'thread-reply', sizes: ['pc'], pc: 440, height: 720, state: replying,
    before: () => setDraft(threadDraftKey('work', 'p2'), 'And tell me which test file it touched.'),
    draw: () => thread(() => null), act: () => tap('input[data-field="thread-also"]', 'input[data-field="thread-also"]:checked') },
  // its worker waiting on the user: no card of its own (the Desk's chat has it), a line over the composer taking the chat there
  { name: 'thread-asks', sizes: ['pc'], pc: 440, height: 720, state: (s) => permission(putOff(s)), draw: () => thread(() => null), act: () => shown('[data-thread-asks]') },
  // a PC's right pane where no thread is open: personal's Recent activity, by day, the line where the user last looked,
  // the rows its chat has a post for (a pointer) and the others; folded, a strip at the window's edge
  { name: 'activity', sizes: ['pc'], pc: 392, height: 720, draw: activity, act: () => shown('#activity-pane [data-activity-seen]') },
  { name: 'activity-strip', sizes: ['pc'], pc: 44, height: 320, before: () => setFolded(true), draw: activity, act: () => shown('#activity-pane[data-folded] [data-activity-new]') },
  // a message ■ cut short ("interrupted" after its time), what it had said in reply by then ("cut off")
  { name: 'chat-interrupt', draw: () => deskChat('hl:personal', (items) => { const i = items.findIndex(isInterrupt); return items.slice(i - 2, i + 1); }) },
  // a reply, what it quotes on top, and its own ↩ (focused, as a keyboard does: on a PC it shows in its bubble's corner)
  { name: 'chat-reply', sizes: ['phone', 'pc'], draw: () => deskChat('hl:personal', (items) => items.filter((it) => it.kind === 'user' && !!parseQuote(it.text))),
    act: async () => { (await shown('[data-chat] .chat-quote-ref')).closest('.chat-item')?.querySelector<HTMLElement>('.chat-reply')?.focus(); } },
  // where a compaction cut a Desk's conversation, with what it did to the context (its State's); Claude Code's own near the
  // limit, with none (older than the State's last 20); and a /compact that failed, in orange
  { name: 'chat-compaction', sizes: ['phone', 'narrow-phone'], draw: async () => {
    const [done] = conversationItems(await transcript('hl:personal')).filter((it) => it.kind === 'user' && COMPACTION.test(it.text));
    const line = (text: string): TimelineItem => ({ kind: 'user', text, sidechain: false, ts: done.ts });
    return <Chat desk compactions={desk('personal').headless.compactions}
      items={[done, line('[yoicks] compacted automatically'), line('[yoicks] compaction failed: Not enough messages to compact.')]} />;
  } },
  // the Desk's outbox after its last reply: a message sent mid-turn, waiting (a darker bubble, a clock and its words); one its child never took in, "Not sent", with
  // Resend, Copy and Dismiss
  { name: 'chat-outbox', sizes: ['phone', 'pc'], draw: async () => {
    const items = conversationItems(await transcript('hl:personal'));
    const [queued] = desk('personal').headless.outbox;
    return <Chat desk items={items.slice(-1)} outbox={[{ id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', text: 'Does the toast still cover it here?', images: 1,
      at: queued.at - 100_000, state: 'undelivered' }, queued]} />;
  } },
  // the Desk's orchestrator at work, after the message queued behind its turn: what it does, where its reply will come
  { name: 'chat-typing', sizes: ['phone', 'narrow-phone'], draw: async () =>
    <Chat desk items={conversationItems(await transcript('hl:personal')).slice(-1)} outbox={desk('personal').headless.outbox} typing="agent_read flaky-test" /> },
  // an orchestrator's message's menu (a phone's tap, a PC's right click): Reply, Add to to-do, Copy
  { name: 'chat-menu', sizes: ['phone', 'pc'], draw: () => <Chat desk items={[{ kind: 'assistant', text: OPTIONS, sidechain: false, ts: null }]} />,
    act: async () => {
      const msg = await shown('[data-chat] .chat-assistant');
      const { left, top } = msg.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, clientX: left + 40, clientY: top + 24 };
      msg.dispatchEvent(new Event('touchstart', { bubbles: true }));
      msg.dispatchEvent(new MouseEvent(matchMedia(DESKTOP_QUERY).matches ? 'contextmenu' : 'click', at));
      await shown('[data-action="todo"]');
    } },
  // an Add to to-do sent: the message it is for on top of its bubble (a tap scrolls to it)
  { name: 'chat-add-todo', draw: () => <Chat desk items={[{ kind: 'assistant', text: OPTIONS, sidechain: false, ts: null },
    { kind: 'user', text: quoteLine('add', OPTIONS), sidechain: false, ts: null }]} /> },
  // a message naming the repository it is about (the composer's picker): a dim line over its words
  { name: 'chat-repo', draw: () => <Chat desk items={[{ kind: 'user', text: `${repoLine('/home/u/src/site')}\n\nAdd a page for the schedules.`, sidechain: false, ts: null }]} /> },
  // a schedule's wake-up: its instruction on one line, cut to the chat's width, and all of it after a tap
  { name: 'chat-schedule', draw: () => <Chat desk items={[{ kind: 'user', text: WAKE, sidechain: false, ts: null }]} /> },
  { name: 'chat-schedule-open', draw: () => <Chat desk items={[{ kind: 'user', text: WAKE, sidechain: false, ts: null }]} />,
    act: () => tap('[data-chat] [data-instruction]', '[data-chat] [data-instruction="open"]') },
  // a code block's Copy, shown by a tap on the block (a phone has no hover; else it hides, as ↩)
  { name: 'chat-code-copy', draw: () => <Chat desk items={[{ kind: 'assistant', text: 'Merge it with:\n\n```sh\ngh pr merge 7 --squash --delete-branch\n```', sidechain: false, ts: null }]} />,
    act: () => tap('[data-chat] .chat-code', '[data-chat] .chat-code-copy[data-shown]') },
  // one-line code blocks indented under a list item (one line tall, as at the top level), the first one's Copy shown
  // (focused, as a keyboard does: a PC's click shows none)
  { name: 'chat-code-list', sizes: ['phone', 'pc'], draw: () => <Chat desk items={[{ kind: 'assistant', sidechain: false, ts: null,
    text: 'To connect a phone:\n\n- **The pane**: on the PC, run\n  ```\n  herdr plugin list\n  ```\n  It shows a QR code.\n- **The CLI**:\n  ```sh\n  yoicks qr\n  ```\n\nThen:\n\n```\nyoicks status\n```' }]} />,
    act: async () => { (await shown('[data-chat] .chat-code-copy')).focus(); } },
  { name: 'chat-images', draw: () => deskChat('hl:personal', (items) => items.filter((it) => it.kind === 'user' && !!it.images?.length)),
    act: () => until(() => [...document.images].every((i) => i.complete), 'the images') },
  // a worker waiting on the user, under its notice in the Desk's chat (the fixture's review, p1, on its three questions): its
  // card, closed (who, how many, the first one, Answer…); open, on its first question; on its second, a multiSelect, two
  // ticked and something typed; on its third, a preview and notes; its review; Chat about this open
  { name: 'chat-worker-ask', sizes: ['phone', 'pc'], draw: () => deskChat('hl:personal', blockedNotice), act: () => shown(`${CHAT_ASKED} [data-action=question-open]`) },
  { name: 'chat-worker-ask-open', sizes: ['phone', 'pc'], draw: () => deskChat('hl:personal', blockedNotice), act: () => answer(0) },
  // its row's Answer… took the user there (nav.ts's answerAgent): opened at the chat's top and marked a moment (its outline)
  { name: 'chat-worker-ask-highlight', draw: () => deskChat('hl:personal', blockedNotice),
    act: async () => { (await shown(CHAT_ASKED)).dispatchEvent(new Event('answer')); await shown(`${CHAT_ASKED}[data-highlight] [data-card-head]`); } },
  { name: 'chat-worker-ask-multi', draw: () => deskChat('hl:personal', blockedNotice), act: () => answer(1) },
  { name: 'chat-worker-ask-preview', draw: () => deskChat('hl:personal', blockedNotice), act: () => answer(2) },
  { name: 'chat-worker-ask-review', draw: () => deskChat('hl:personal', blockedNotice), act: () => answer(3) },
  { name: 'chat-worker-ask-chat', draw: () => deskChat('hl:personal', blockedNotice), act: async () => {
    await answer(0);
    await tap(`${CHAT_ASKED} [data-action=question-chat]`, `${CHAT_ASKED} textarea`);
    typeIn(`${CHAT_ASKED} textarea`, 'The Go tests need the fake herdr built first: run them after #110 merges.');
    blur();
  } },
  // the same open in a chat shorter than it, scrolled down past its top: its head stuck to the chat's top, its foot to its bottom
  { name: 'chat-worker-ask-scrolled', height: 420, draw: () => deskChat('hl:personal', blockedNotice),
    act: async () => {
      await answer(1);
      const log = $('[data-chat]')!;
      log.scrollTop += $(CHAT_ASKED)!.getBoundingClientRect().top - log.getBoundingClientRect().top + 40; // its top 40px above the chat's
      await frame();
    } },
  // a permission read off its screen (flaky-test, p2, blocked on its command): always open, every answer; its No's field
  { name: 'chat-worker-ask-command', state: permission, draw: () => <Chat desk items={[{ kind: 'user', text: '[yoicks] flaky-test: working → blocked', sidechain: false, ts: null }]} />,
    act: async () => {
      await tap('[data-chat-prompt="flaky-test"] [data-answer="3"]', '[data-chat-prompt="flaky-test"] textarea');
      typeIn('[data-chat-prompt="flaky-test"] textarea', 'Build only the English pages first: pnpm --dir site build:en');
      blur();
    } },

  // a Desk's question (work's: three of them), above its composer
  { name: 'question', sizes: ['phone', 'pc'], draw: () => <HeadlessQuestions name="work" pending={desk('work').headless.pending} deferred={[]} keep={noop} />,
    act: () => shown('.ask-opt') },
  // its second, the first answered (its first option tapped)
  { name: 'question-step', draw: () => <HeadlessQuestions name="work" pending={desk('work').headless.pending} deferred={[]} keep={noop} />,
    act: async () => { (await shown('#headless-prompt .ask-opt')).click(); await until(() => asks('Checks'), 'its second question'); } },
  // and back on the first, its answer as it was given
  { name: 'question-back', draw: () => <HeadlessQuestions name="work" pending={desk('work').headless.pending} deferred={[]} keep={noop} />,
    act: async () => {
      (await shown('#headless-prompt .ask-opt')).click();
      await until(() => asks('Checks'), 'its second question');
      (await shown('#headless-prompt-back')).click();
      await until(() => asks('Order') && $('#headless-prompt .ask-opt[aria-pressed=true]'), 'its first question, answered');
    } },
  // its Chat about this open: the field of its own under it
  { name: 'question-chat', draw: () => <HeadlessQuestions name="work" pending={desk('work').headless.pending} deferred={[]} keep={noop} />,
    act: async () => { await tap('#headless-prompt-chat', '#headless-prompt-chat-text'); blur(); } },
  // the most its steps get, on the second question, also at 320px: every step in the row, the header on show in full
  { name: 'question-long', sizes: ['phone', 'narrow-phone'], state: long,
    draw: () => <HeadlessQuestions name="work" pending={desk('work').headless.pending} deferred={[]} keep={noop} />,
    act: async () => { (await shown('#headless-prompt .ask-opt')).click(); await until(() => asks(LONG[1]), 'its second question'); } },
  { name: 'question-minimized', draw: () => <HeadlessQuestions name="work" pending={desk('work').headless.pending} deferred={[]} keep={noop} />,
    act: () => tap('#headless-prompt-minimize', '#headless-prompt[data-minimized]') },
  // put off (Answer later): a line above the composer
  { name: 'question-later', draw: () => <HeadlessQuestions name="work" pending={null} deferred={[desk('work').headless.pending!]} keep={noop} />,
    act: () => shown('[data-deferred][data-minimized]') },
  // …and tapped: the same panel, its answers going as a message, Dismiss in place of Chat about this and Answer later
  { name: 'question-later-open', draw: () => <HeadlessQuestions name="work" pending={null} deferred={[desk('work').headless.pending!]} keep={noop} />,
    act: () => tap('[data-deferred] [data-action=question-expand]', '[data-deferred] .ask-opt') },
  // a pane's answer panel: the menu read off its screen (p1's), the screen under it
  { name: 'pane-prompt', draw: async () => {
    const ansi = (await apiGet<ReadResponse>('/api/panes/p1/read?format=ansi')).ansi ?? '';
    const text = stripAnsi(ansi);
    return <PromptPanel paneId="p1" prompt={{ parsed: parsePrompt(text), id: promptIdentity(text), screen: ansiToHtml(ansi) }}
      view={{ answered: noop, reread: async () => {}, setMode: noop }} />;
  }, act: () => shown('#chat-prompt .ask-opt') },

  // the composer: a Desk's, empty; with a draft; a quote (a Reply) over it; locked by an open question; a pane's, with its keys
  { name: 'composer', draw: () => <InputBar paneId="hl:personal" desk name="personal" locked={false} /> },
  { name: 'composer-draft', before: () => setDraft(draftKey('', 'personal'), 'Merge #109 first,\nthen #108 once its CI is green.'),
    draw: () => <InputBar paneId="hl:personal" desk name="personal" locked={false} /> },
  { name: 'composer-quote', before: () => setQuote(draftKey('', 'personal'), quoteLine('you', 'Started **flaky-test**. Two PRs are open: #108 and #109.')),
    draw: () => <InputBar paneId="hl:personal" desk name="personal" locked={false} /> },
  // the repository its next message is about, picked (over a quote); its picker open: Any, the Desk's own list, where its agents are
  { name: 'composer-repo', before: () => { setQuote(draftKey('', 'personal'), quoteLine('you', 'Started **flaky-test**. Two PRs are open: #108 and #109.')); setRepo(draftKey('', 'personal'), '/home/u/src/site'); },
    draw: () => <InputBar paneId="hl:personal" desk name="personal" locked={false} /> },
  { name: 'composer-repo-picker', sizes: ['phone', 'pc'], draw: () => <InputBar paneId="hl:personal" desk name="personal" locked={false} />,
    act: () => tap('#btn-repo', '[data-repo-picker] [data-repo="/home/u/src/site"]') },
  // what the Desk's latest reply suggests sending next, over the composer (a tap sends one, its pencil edits it first)
  { name: 'composer-suggestions', before: () => setSuggestions('hl:personal', ['マージした', 'お願い', 'Wait for CI first']),
    draw: () => <InputBar paneId="hl:personal" desk name="personal" locked={false} /> },
  { name: 'composer-locked', draw: () => <InputBar paneId="hl:work" desk name="work" locked /> },
  { name: 'composer-pane', draw: () => <InputBar paneId="p3" desk={false} name="" locked={false} /> },

  // a Desk's status bar: a running one's (on a phone its usage, model and ⋮), one with warnings (a PC's has those alone:
  // its topbar has the rest); a stopped one never run has none
  { name: 'home-status', draw: () => <DeskStatus name="personal" state={store.appState} actions={deskActions} /> },
  { name: 'home-status-headless', sizes: ['phone', 'pc'], draw: () => <DeskStatus name="work" state={store.appState} actions={deskActions} /> },
  // a Desk's topbar: on a phone its square (what waits at the other Desks), its name and state, and Needs you, the two
  // ways to its drawer of Desks (narrow: the name cut short first); on a PC its header (status, usage, model, ⋮) as wide
  // as the screen beside the rail
  { name: 'home-topbar', sizes: ['phone', 'narrow-phone'], draw: () => bar(deskTopbar('hl:personal', 'personal', deskActions)) },
  { name: 'home-topbar-stopped', draw: () => bar(stoppedDeskTopbar('side')) },
  { name: 'home-header', sizes: ['pc'], pc: 1032, draw: () => bar(deskTopbar('hl:work', 'work', deskActions)) },
  // a phone's drawer of Desks: the rail (personal on show), then personal's column, as a PC's sidebar
  { name: 'desk-drawer', sizes: ['phone', 'narrow-phone'], before: () => openDeskDrawer('personal'),
    draw: () => <DeskDrawer desk="personal" dot={<div className="conn-dot connected" />} />,
    act: () => shown(`[data-desk-drawer] #desk-panel ${ASKED}`), clip: () => $('.desk-drawer-content') },
  // its Activity tab: personal's Recent activity in place of its column, two lines a row at most, a PR's link under its words
  { name: 'desk-drawer-activity', sizes: ['phone', 'narrow-phone'], before: () => openDeskDrawer('personal'),
    draw: async () => { await personalChat(); return <DeskDrawer desk="personal" dot={<div className="conn-dot connected" />} />; },
    act: () => tap('[data-desk-drawer] [data-desk-tabs] input[value="activity"]', '[data-desk-drawer] [data-activity-seen]'), clip: () => $('.desk-drawer-content') },

  // what a Desk's bar opens: its usage, its ⋮
  { name: 'usage-popover', draw: () => <DeskStatus name="work" state={store.appState} actions={deskActions} />,
    act: () => tap('[data-action=usage]', '[data-usage-resets] [data-limit]') },
  { name: 'home-menu', draw: () => <DeskStatus name="personal" state={store.appState} actions={deskActions} />,
    act: () => tap('#btn-desk-menu', '#hm-compact') }, // its conversation: Compact, Reload rules (its child hasn't read them), Clear, Stop
  // an agent row's menu: on a phone Open, Ask, Stop; on a PC Open in herdr and Show here first
  { name: 'agent-menu', sizes: ['phone', 'pc'], pc: 320, pad: 6, draw: () => <AgentRow card={card('p2')} ask={noop} />,
    act: () => tap('[data-agent-menu="p2"]', '[data-agent-more="p2"]') },
  // on a PC (a mouse) a row hovered shows its actions in its time's and status's place, at its right end: Ask (a running
  // Desk's), Open in herdr, ⋯ (here focused from the keyboard, which shows them too: a shot has no pointer); a waiting
  // agent's, its question and answers as they were; one under Other, no Ask. On a touch screen a long press opens its
  // menu's actions in a sheet, and a swipe left uncovers Ask and More
  { name: 'agent-hover', sizes: ['pc'], pc: 320, pad: 6, draw: () => <AgentRow card={card('p2')} ask={noop} thread="personal" />,
    act: async () => { (await shown('[data-agent-menu="p2"]')).focus(); } },
  { name: 'agent-hover-blocked', sizes: ['pc'], pc: 320, pad: 6, draw: () => <AgentRow card={card('p1')} ask={noop} />,
    act: async () => { await shown(ASKED); (await shown('[data-agent-menu="p1"]')).focus(); } },
  { name: 'agent-hover-other', sizes: ['pc'], pc: 320, pad: 6, draw: () => <AgentRow card={card('p6')} />,
    act: async () => { (await shown('[data-agent-menu="p6"]')).focus(); } },
  { name: 'agent-longpress', pad: 6, draw: () => <AgentRow card={card('p2')} ask={noop} />,
    act: async () => { await press('[data-agent-menu="p2"]'); await shown('[data-agent-sheet] [data-action=show]'); }, clip: () => $('.row-sheet-content') },
  { name: 'agent-swipe-more', pad: 6, draw: () => <AgentRow card={card('p2')} ask={noop} />,
    act: async () => { await swipe('[data-agent-menu="p2"]', -0.9, true); await shown('[data-swipe=left] [data-agent-acts]'); } },
  // Stop agent…, from its menu: the row asks first, saying a working agent's turn is cut off
  { name: 'agent-stop-confirm', sizes: ['phone', 'pc'], pc: 320, pad: 6, draw: () => <AgentRow card={card('p2')} ask={noop} />,
    act: async () => { await tap('[data-agent-menu="p2"]', '[data-agent-more="p2"] [data-action=stop]'); await tap('[data-agent-more="p2"] [data-action=stop]', '[data-agent-stop="p2"]'); blur(); } },
  // a blocked agent's row, the way to its card in the Desk's chat: the fixture's p1 (its transcript's questions: how many,
  // their headers, the first one, Answer…), and flaky-test (p2) on a permission its screen shows
  { name: 'agent-ask', sizes: ['phone', 'pc'], pc: 320, pad: 6, draw: () => <AgentRow card={card('p1')} ask={noop} />, act: () => shown(ASKED) },
  { name: 'agent-ask-command', pad: 6, state: permission, draw: () => <AgentRow card={card('p2')} ask={noop} />, act: () => shown('[data-row-prompt="p2"]') },
  // a review in crit running: the agent's row says so, its menu has Open review and Stop review (the to-do item's too)
  { name: 'agent-menu-review', pc: 320, pad: 6, state: reviewing, draw: () => <AgentRow card={card('p2')} ask={noop} />,
    act: () => tap('[data-agent-menu="p2"]', '[data-agent-more="p2"]') },
  { name: 'todo-menu-review', pad: 16, state: reviewing, draw: () => <Todos o={desk('personal')} now={Date.now()} ask={noop} />,
    act: () => tap('.desk-todo', '[data-todo-menu]') },
  // a finished review no one could take (its agent gone): on its Desk, to copy, show or dismiss
  { name: 'review-undelivered', state: reviewing, draw: () => <DeskStatus name="personal" state={store.appState} actions={deskActions} />,
    act: () => tap('[data-kind=review] [data-action=review-show]', '[data-review-text]'), clip: () => $('#desk-warnings') },
  // a to-do item's menu, and Snooze…'s choices right under Snooze… in it (at 320px too: a label and its day on two lines; on
  // a PC in the Desk's column), and under them Pick a date & time…'s day and time of day, 24-hour
  { name: 'todo-menu', pad: 16, draw: () => <Todos o={desk('personal')} now={Date.now()} ask={noop} />,
    act: () => tap('.desk-todo', '[data-todo-menu]') },
  { name: 'todo-snooze', sizes: ['phone', 'narrow-phone', 'pc'], pc: 300, pad: 16, draw: () => <Todos o={desk('personal')} now={Date.now()} ask={noop} />,
    act: async () => { await tap('.desk-todo', '[data-todo-menu]'); await tap('[data-todo-menu] [data-action=todo-snooze]', '[data-snooze]'); } },
  { name: 'todo-snooze-own', sizes: ['phone', 'pc'], pc: 300, pad: 16, draw: () => <Todos o={desk('personal')} now={Date.now()} ask={noop} />,
    act: async () => {
      await tap('.desk-todo', '[data-todo-menu]');
      await tap('[data-todo-menu] [data-action=todo-snooze]', '[data-snooze]');
      await tap('[data-todo-menu] [data-action=snooze-own]', '[data-snooze-time]');
    } },
  // on a PC (a mouse: no ○), in the Desk's column, an item hovered shows ✓ and ⋯ over its right end, as an agent row its own (here focused from
  // the keyboard, which shows them too: a shot has no pointer); one ticked off (a phone's ○) says so, with Undo, until its
  // request goes
  { name: 'todo-hover', sizes: ['pc'], pc: 300, pad: 20, draw: () => <Todos o={desk('personal')} now={Date.now()} ask={noop} />,
    act: async () => { (await shown('[data-todo="d4e5f6"]')).focus(); } },
  { name: 'todo-undo', sizes: ['phone', 'pc'], pc: 300, pad: 20, draw: () => <Todos o={desk('personal')} now={Date.now()} ask={noop} />,
    act: async () => { await tap('[data-todo="d4e5f6"] [data-action=todo-check]', '[data-todo-undo]'); blur(); } },
  // a touch screen's: an item swiped right, past where a lift ticks it off (the finger still down); one swiped left, Snooze,
  // Dismiss and More out (lifted); and a long press's sheet of its actions
  { name: 'todo-swipe-done', pad: 20, draw: () => <Todos o={desk('personal')} now={Date.now()} ask={noop} />,
    act: async () => { await swipe('[data-todo="d4e5f6"]', 0.45, false); await shown('[data-armed]'); } },
  { name: 'todo-swipe-more', pad: 20, draw: () => <Todos o={desk('personal')} now={Date.now()} ask={noop} />,
    act: async () => { await swipe('[data-todo="d4e5f6"]', -0.9, true); await shown('[data-swipe=left] [data-todo-acts]'); } },
  { name: 'todo-longpress', pad: 20, draw: () => <Todos o={desk('personal')} now={Date.now()} ask={noop} />,
    act: async () => { await press('[data-todo="a1b2c3"]'); await shown('[data-todo-sheet] [data-action=todo-done]'); }, clip: () => $('.row-sheet-content') },
  // Snooze's choices where it was tapped: under Snooze… in the sheet, and for a swipe's Snooze under the item
  { name: 'todo-longpress-snooze', pad: 20, draw: () => <Todos o={desk('personal')} now={Date.now()} ask={noop} />,
    act: async () => { await press('[data-todo="a1b2c3"]'); await tap('[data-todo-sheet] [data-action=todo-snooze]', '[data-todo-sheet] [data-snooze-at]'); blur(); },
    clip: () => $('.row-sheet-content') },
  { name: 'todo-swipe-snooze', pad: 20, draw: () => <Todos o={desk('personal')} now={Date.now()} ask={noop} />,
    act: async () => { await swipe('[data-todo="d4e5f6"]', -0.9, true); await tap('[data-todo-acts="d4e5f6"] [data-action=swipe-snooze]', '[data-snooze-panel]'); blur(); } },

  // a PC's: a Desk's panel (what waits there, its agents), one with a question put off, and the rail of Desks
  { name: 'home-panel', sizes: ['pc'], pc: 300, draw: () => <DeskPanel name="personal" />, act: () => shown(ASKED) },
  { name: 'home-panel-later', sizes: ['pc'], pc: 300, state: putOff, draw: () => <DeskPanel name="work" /> },
  { name: 'rail', sizes: ['pc'], pc: 368, height: 720, // personal on show: marked, its column beside the rail
    draw: () => <div style={{ display: 'flex', flex: 1, minHeight: 0 }}><Sidebar dot={<div className="conn-dot connected" />} desk="personal" /></div>, act: () => shown(ASKED) },

  // a stopped Desk (its Start), one that has never run (what a Desk is), and the screen with no Desk at all
  { name: 'home-stopped', height: 420, draw: () => <StoppedDesk name="side" /> },
  { name: 'home-first', height: 420, state: firstRun, draw: () => <StoppedDesk name="default" /> },
  { name: 'no-homes', height: 420, state: (s) => ({ ...firstRun(s), orchestrators: [] }), draw: () => <NoDesks /> },

  // a Desk's Rules sheet (its local.md in the editor), its preview, the bundled rules
  { name: 'rules', sizes: ['phone', 'pc'], before: () => openRules('personal'), draw: () => <RulesSheet />,
    act: () => until(() => $<HTMLTextAreaElement>('#rules-input')?.value, 'local.md'), clip: () => $('.rules-sheet') },
  { name: 'rules-preview', before: () => openRules('personal'), draw: () => <RulesSheet />, clip: () => $('.rules-sheet'),
    act: async () => { await until(() => $<HTMLTextAreaElement>('#rules-input')?.value, 'local.md'); await tap('#rules-view input[value=preview]', '#rules-preview'); } },
  { name: 'rules-builtin', before: () => openRules('personal'), draw: () => <RulesSheet />, clip: () => $('.rules-sheet'),
    act: async () => { await until(() => $<HTMLTextAreaElement>('#rules-input')?.value, 'local.md'); await tap('#rules-files-tab-builtin', '#rules-builtin'); } },
  // Settings' Desks, in its sheet: on the Desk on screen (side: another env variable, an account directory that isn't
  // there), a phone's chips or a PC's list beside it; personal's rules (not read yet) and schedules (one failing); one
  // variable's Replace; the form for one more Desk
  { name: 'home-settings', sizes: ['phone', 'pc'], before: onDesk('side'), draw: settingsSheet,
    act: () => shown('.settings-sheet [data-desk-editor]'), clip: () => $('.settings-sheet') },
  { name: 'settings-home', draw: settings, act: () => shown('[data-action=rules]'), clip: () => $('[data-action=rules]')?.closest('.settings-section') },
  // a value typed: hidden, as a password (made up: the shots are public)
  { name: 'home-env', before: onDesk('side'), draw: settings, clip: () => $('[data-env]'),
    act: async () => {
      await tap('[data-env-var] [data-action=env-replace]', '[data-env-editor]');
      $<HTMLInputElement>('[data-field=env-value]')!.value = 'made-up-value';
    } },
  { name: 'home-add', draw: settings, act: () => tap('[data-settings-desk="+"]', '[data-desk-editor=""]') },
  // a Desk's Schedules sheet (personal: one that ran, one whose check fails, one turned off), a schedule's editor (the
  // failing one: every, between, days, its check), a new one's (at a time) and one from the
  // To-do watch template: Add from template…'s menu open, and the editor it fills
  { name: 'schedules', sizes: ['phone', 'pc'], before: () => openSchedules('personal'), draw: () => <SchedulesSheet />,
    act: () => shown('.schedules-sheet [data-schedule]'), clip: () => $('.schedules-sheet') },
  { name: 'schedule-edit', before: () => openSchedules('personal'), draw: () => <SchedulesSheet />, clip: () => $('.schedules-sheet'),
    act: () => tap('[data-schedule=reviews] [data-action=schedule-open]', '[data-schedule-editor=reviews]') },
  { name: 'schedule-new', before: () => openSchedules('personal'), draw: () => <SchedulesSheet />, clip: () => $('.schedules-sheet'),
    act: () => tap('.schedules-sheet [data-action=schedule-add]', '.schedules-sheet [data-schedule-editor] [data-field=at]') },
  { name: 'schedule-templates', before: () => openSchedules('personal'), draw: () => <SchedulesSheet />, clip: () => $('.schedules-sheet'),
    act: () => tap('.schedules-sheet [data-action=schedule-from-template]', '[data-templates] [data-template=todo-watch]') },
  { name: 'schedule-template', before: () => openSchedules('personal'), draw: () => <SchedulesSheet />, clip: () => $('.schedules-sheet'),
    act: async () => {
      await tap('.schedules-sheet [data-action=schedule-from-template]', '[data-templates] [data-template=todo-watch]');
      await tap('[data-templates] [data-template=todo-watch]', '.schedules-sheet [data-schedule-editor=todo-watch] [data-field=every]');
    } },
  // the check opened over the whole screen (⤢), a script in it: unwrapped, its long line past the edge; a PC's in focus
  { name: 'schedule-check', sizes: ['phone', 'pc'], before: () => openSchedules('personal'), draw: () => <SchedulesSheet />, clip: () => $('[data-check-editor]'),
    act: async () => {
      await tap('[data-schedule=reviews] [data-action=schedule-open]', '[data-schedule-editor=reviews]');
      await tap('[data-action=check-expand]', '[data-check-editor] textarea');
      const t = $<HTMLTextAreaElement>('[data-check-editor] textarea')!;
      t.value = CHECK_SCRIPT;
      if (matchMedia(WIDE_QUERY).matches) await until(() => document.activeElement === t, 'the script in focus');
    } },
  // its lower part: what wakes the Desk (a check, counting new lines), the instruction and the example of the message
  { name: 'schedule-wake', before: () => openSchedules('personal'), draw: () => <SchedulesSheet />, clip: () => $('.schedules-sheet [data-field=wake]'),
    act: async () => {
      await tap('.schedules-sheet [data-action=schedule-from-template]', '[data-templates] [data-template=todo-watch]');
      await tap('[data-templates] [data-template=todo-watch]', '.schedules-sheet [data-schedule-editor=todo-watch] [data-field=example]');
    } },

  // Settings' General, a section each: this device's, the connection, the bridge's config.json, sign-out; what config.json
  // has that the bridge hasn't taken up (and its restart, over both parts); the public URL's field and a launch profile's
  ...([['notifications', 'Notifications'], ['connection', 'Connection'], ['bridge', 'Bridge'], ['profiles', 'Launch profiles'], ['account', 'Account']] as const).map(([name, title]): Shot => ({
    name: `settings-${name}`, draw: settings, act: general, clip: section(title),
  })),
  { name: 'settings-config-stale', draw: settings, act: () => shown('#config-stale'), clip: () => $('#config-stale') },
  { name: 'settings-public-url', draw: settings, act: async () => { await general(); await tap('#btn-public-url', '#public-url-editor'); }, clip: () => $('#public-url-editor') },
  // a launch profile's command, one argument per line, under its row (claude-sonnet: one of the file's, so Take out…)
  { name: 'settings-profile-edit', draw: settings, clip: section('Launch profiles'),
    act: async () => { await general(); await tap('[data-profile="claude-sonnet"] [data-action=profile-edit]', '[data-profile-editor="claude-sonnet"]'); } },

  // a pane's drawer's header (its name, where it is, Chat | Term, ⋮), and a pane on its terminal (the screen, the
  // composer, the keys)
  { name: 'drawer-head', sizes: ['phone', 'pc'], draw: () => <AgentDrawer sheet={{ paneId: 'p5', key: 1, open: true, opener: null, openedPane: 'p5' }}
    actions={() => ({ rename: noop, clear: noop, stop: noop, openInHerdr: noop })} />, clip: () => $('.agent-drawer-head'),
    act: () => until(() => $('.agent-drawer .chat-item') && getComputedStyle($('#btn-view-toggle')!).display !== 'none', 'its chat, and Chat | Term') },
  { name: 'terminal', draw: () => <Terminal paneId="p3" />, act: () => until(() => $('#term-live')?.textContent?.trim(), 'the screen') },
  { name: 'token', height: 560, draw: () => <Token onToken={noop} /> },
];

// ── the page ──

/** #/shot lists the shots: e2e.ts reads them, a person picks one */
function Catalog() {
  return (
    // its own scroller: the app's body doesn't scroll
    <div style={{ height: '100dvh', overflowY: 'auto', padding: 16 }}>
      <h1 style={{ fontSize: 18, marginBottom: 4 }}>{`Components (${shots.length})`}</h1>
      <p style={{ fontSize: 13, color: 'var(--color-text-dim)', marginBottom: 12 }}>Each is drawn at this window's width: a phone's (390px, 320px) or a PC's (1280px, as shot), as its sizes say.</p>
      <ul>{shots.map((s) => <li key={s.name}><a href={`#/shot/${s.name}`} style={{ color: 'var(--color-accent)' }}>{s.name}</a>{` · ${(s.sizes ?? ['phone']).join(', ')}`}</li>)}</ul>
    </div>
  );
}

/** A Storage that lives as long as the page. */
function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => m.clear(),
  };
}

/** Draws #/shot/<name> (main.tsx; the stand-in's ?token= gives the api its token). */
export async function mount(): Promise<void> {
  const say = (v: string): void => { document.body.dataset.shot = v; };
  addEventListener('hashchange', () => location.reload()); // the catalog's links: each shot on a page of its own
  // in place of #app, the shell's column (index.html's first paint in it): the page has the component alone
  const host = document.createElement('div');
  document.getElementById('app')!.replaceWith(host);
  const root = createRoot(host);
  const name = location.hash.replace(/^#\/shot\/?/, '');
  try {
    // each shot from scratch, as e2e.ts's own browser context has it: no draft, quote or seen-done another one left. In
    // a storage of its own, in memory: the origin's (the app opened on it, its unsent drafts) is never touched, but for
    // the token, which loadToken keeps there for the next shot's page
    const token = loadToken();
    Object.defineProperty(window, 'localStorage', { value: memoryStorage(), configurable: true });
    if (token) setToken(token);
    store.seenDone = {}; // read from storage as store.ts loaded
    store.threadsCollapsed = false;
    if (!name) {
      (window as { shotList?: unknown }).shotList = shots.map((s) => ({ name: s.name, sizes: s.sizes ?? ['phone'] }));
      root.render(<MantineProvider theme={theme} forceColorScheme="dark"><Catalog /></MantineProvider>);
      say('index');
      return;
    }
    const shot = shots.find((s) => s.name === name);
    if (!shot) { say('unknown'); return; }
    const base = await apiGet<AppState>('/api/state');
    setAppState(shot.state ? shot.state(base) : base);
    shot.before?.();
    const node = await shot.draw();
    const width = matchMedia(WIDE_QUERY).matches ? shot.pc ?? PC_COLUMN : innerWidth;
    const box = { padding: shot.pad, ...(shot.height && { display: 'flex', flexDirection: 'column', height: shot.height } as const) };
    root.render(<MantineProvider theme={theme} forceColorScheme="dark"><div id="shot" style={{ width, ...box }}>{node}</div></MantineProvider>);
    await shown('#shot');
    await shot.act?.();
    const clip = shot.clip ? await until(shot.clip, `${name}'s clip`) : $('#shot')!;
    clip.setAttribute('data-shot-clip', '');
    say('ready');
  } catch (err) {
    console.error(err);
    say('failed');
  }
}
