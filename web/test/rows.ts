// What the tests of the Desk's lists and of the question cards share (desk/DeskPanel, AgentRow, Sidebar;
// questions/QuestionCard): the recorded State and its fixtures, a bridge answering a pane's question and screen, the
// rows' queries. The recorded State: personal (p4, running; its account p1 p3 p4) and work (stopped, its account
// unknown: every agent); agents p1 (working) p7 (unknown) p6 (blocked, its account no Desk's) p3 (done, w-review).
import { act, type ReactNode } from 'react';
import { vi } from 'vitest';
import { READ_SOON } from '../src/questions/questions.ts';
import { clearToasts } from '../src/shared/notify.ts';
import { setAppState, store } from '../src/shared/store.ts';
import { WIDE_QUERY } from '../src/theme.ts';
import type { AgentStatus, AppState, PaneNode, QuestionResponse, TodoItem } from '../src/types.ts';
import { state as recorded } from './contract.gen.ts';
import { fakeMedia, fire, render } from './render.ts';

export const fresh = (): AppState => structuredClone(recorded);
/** The recorded State, edited by `edit`. */
export const edited = (edit: (s: AppState) => void): AppState => {
  const s = fresh();
  edit(s);
  return s;
};
export const paneOf = (s: AppState, id: string): PaneNode =>
  s.workspaces
    .flatMap((w) => w.tabs)
    .flatMap((t) => t.panes)
    .find((p) => p.paneId === id)!;
/** The recorded State, p6 named w-6 by herdr and `status`; `account`: personal's account lists it too. */
export const p6 = (status: AgentStatus, account = false): AppState =>
  edited((s) => {
    Object.assign(paneOf(s, 'p6').agent!, { herdrName: 'w-6', status });
    if (account) s.orchestrators[0].agents.push('p6');
  });
export const item = (id: string, text: string, due: number | null = null): TodoItem => ({
  id,
  text,
  agent: null,
  url: null,
  due,
  createdAt: Date.now() - 60_000,
  note: null,
  topic: null,
  source: null,
});
/** A question of p6's transcript, and the screens of a question and of a permission for its screen's reads. */
export const ASK: Required<QuestionResponse> = {
  id: 'toolu_1',
  questions: [
    {
      question: 'Which branch?',
      header: 'Base',
      multiSelect: false,
      options: [
        { label: 'main', description: 'Ship it' },
        { label: 'docs', description: 'Its own branch' },
      ],
    },
    {
      question: 'Which sections?',
      header: 'Sections',
      multiSelect: true,
      options: [
        { label: 'Fields', description: '' },
        { label: 'Errors', description: '' },
        { label: 'Examples', description: '' },
      ],
    },
    {
      question: 'Which layout?',
      header: 'Layout',
      multiSelect: false,
      options: [
        { label: 'Table', description: '', preview: '<b>| a |</b>' },
        { label: 'List', description: '', preview: '- a\n- b' },
      ],
    },
  ],
};
export const ASK_SCREEN = [
  '─'.repeat(40),
  ' ☐ Fruit',
  'Pick a fruit',
  '',
  '❯ 1. apple',
  '     Crisp and sweet',
  '  2. banana',
  '  3. Type something.',
  '─'.repeat(40),
  '  4. Chat about this',
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
].join('\n');
export const PERMISSION = [
  '─'.repeat(40),
  ' Bash command',
  ' pnpm test',
  '╌'.repeat(40),
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. Yes, and always allow pnpm test',
  '   3. No',
  '',
  ' Esc to cancel · Tab to amend',
].join('\n');

/** React's work and the promises it set off, settled. */
export const flush = (): Promise<void> =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
/** A blocked pane's none in its transcript counted, with fake timers: it is read again READ_SOON on (questions.ts), then its screen. */
export async function look(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(READ_SOON);
  });
  await flush();
}
/** `ms` of real time, under act. */
export const wait = (ms = 20): Promise<void> =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
/** A touch event of `type` on `el`, `fingers` down after it. */
export const touch = (el: Element, type: string, fingers = 0): Promise<void> =>
  fire(() =>
    el.dispatchEvent(
      new TouchEvent(type, {
        bubbles: true,
        touches: Array.from({ length: fingers }, () => ({ clientX: 0 }) as Touch),
      }),
    ),
  );

// The bridge: a pane's question (none: none; null: its read fails) and its screen (none: an answer with no screen), what
// any other request gets, and every request.
export const bridge = {
  questions: {} as Record<string, QuestionResponse | null>,
  screens: {} as Record<string, string>,
  answer: { status: 200, body: { ok: true } as unknown },
  reqs: [] as Array<{ method: string; url: string; body: unknown }>,
};
/** The panes of the GETs whose url has `what` ('/question', '/read?'). */
export const gets = (what: string): string[] =>
  bridge.reqs
    .filter((q) => q.method === 'GET' && q.url.includes(what))
    .map((q) => decodeURIComponent(q.url.split('/')[3]));
export const urls = (method: string): string[] => bridge.reqs.filter((q) => q.method === method).map((q) => q.url);

const mounted: Array<() => Promise<void>> = [];
/** `node` drawn (on `state`, when given) until `cleanup`. */
export async function mount(node: ReactNode, state?: AppState | null): Promise<HTMLElement> {
  if (state !== undefined) setAppState(state);
  const r = await render(node);
  mounted.push(r.unmount);
  return r.container;
}
export async function unmountAll(): Promise<void> {
  for (const u of mounted.splice(0)) await u();
}

/** A fresh bridge, no done seen, the Desk on show personal, a PC (`wide`) or a phone: matchMedia's setter. */
export function setup(wide: boolean): (on: boolean) => Promise<void> {
  Object.assign(bridge, { questions: {}, screens: {}, answer: { status: 200, body: { ok: true } }, reqs: [] });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    bridge.reqs.push({
      method: init.method ?? 'GET',
      url,
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    const pane = decodeURIComponent(url.split('/')[3] ?? '');
    const q = bridge.questions[pane];
    const [status, body] = /\/question$/.test(url)
      ? q === null
        ? [500, { error: { code: 'error', message: 'herdr is gone' } }]
        : [200, q ?? { id: '' }]
      : /\/read\?/.test(url)
        ? [200, pane in bridge.screens ? { ansi: bridge.screens[pane] } : {}]
        : [bridge.answer.status, bridge.answer.body];
    return { ok: status < 400, status, json: async () => body };
  });
  store.seenDone = {};
  clearToasts();
  location.hash = '#/desk/personal';
  return fakeMedia(WIDE_QUERY, wide);
}
/** What `setup` and `mount` did undone, the State gone (its panes' reads and prompts with it). */
export async function cleanup(): Promise<void> {
  vi.useRealTimers();
  await unmountAll();
  await act(async () => setAppState(null));
  clearToasts();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
}

export const row = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`.agent-row[data-pane-id="${id}"]`)!;
/** Row `id`'s menu, open */
export const menu = (id = 'p3'): HTMLElement | null => document.querySelector<HTMLElement>(`[data-agent-more="${id}"]`);
export const menuItems = (id = 'p3'): string[] =>
  [...menu(id)!.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent!);
/** Row `id`'s sheet (a phone's: its menu's actions), and what it says but for its Cancel */
export const sheet = (id = 'p3'): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-agent-sheet="${id}"]`);
export const sheetItems = (id = 'p3'): string[] =>
  [...sheet(id)!.querySelectorAll('[data-action]:not([data-action="sheet-cancel"])')].map(
    (e) => e.querySelector('.flex-1')!.textContent!,
  );
/** Row `id`'s button for a keyboard and a screen reader, a phone's (a long press opens the same sheet) */
export const actionsButton = (id = 'p3'): HTMLElement | null =>
  row(id).parentElement!.querySelector<HTMLElement>(
    `.agent-row[data-pane-id="${id}"] + div [data-action="agent-actions"]`,
  );
export const openSheet = (id = 'p3'): Promise<void> => fire(() => actionsButton(id)!.click());
/** `action` in row `id`'s sheet, opened for it */
export async function pick(action: string, id = 'p3'): Promise<void> {
  await openSheet(id);
  await fire(() => sheet(id)!.querySelector<HTMLElement>(`[data-action="${action}"]`)!.click());
}
/** Row `id`'s menu opened by a click on the row (a PC's width) */
export const openMenu = (id = 'p3'): Promise<void> => fire(() => row(id).click());
/** `action` in row `id`'s menu, opened for it */
export async function choose(action: string, id = 'p3'): Promise<void> {
  await openMenu(id);
  await fire(() => menu(id)!.querySelector<HTMLElement>(`[data-action="${action}"]`)!.click());
}
