/** What more than one feature's shots use: a shot's type, the fixture's data as the app reads it, taps and fingers,
 *  the chat and Settings they draw in. */
import { type ReactNode, useEffect, useRef } from 'react';
import { createChatLog } from '../chat/ChatLog.tsx';
import { agentCards } from '../desk/AgentRow.tsx';
import { apiGet } from '../shared/api.ts';
import { store } from '../shared/store.ts';
import { LONG_PRESS } from '../shared/swipe.ts';
import { WIDE_QUERY } from '../theme.ts';
import { Todos } from '../todos/Todos.tsx';
import { conversationItems } from '../transcript/conversation.ts';
import type { TimelineItem } from '../transcript.ts';
import type { AppState, HeadlessCompaction, HeadlessOutgoing, OrchestratorView, TranscriptResponse } from '../types.ts';

/** tools/e2e/shots.ts's sizes: a phone (390px), a PC (1280px), the narrowest phone (320px). */
type Size = 'phone' | 'pc' | 'narrow-phone';

export interface Shot {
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
  /** a menu it opens is shot alone (index.tsx): `place` keeps what it opened from in the shot, to show where it opens */
  place?: boolean;
  /** the sizes at which it shows how its parts sit together alone: each of them a plain box (`BOXES`) */
  layout?: Size[];
}
/** the size it is drawn at */
export const size = (): Size => (matchMedia(WIDE_QUERY).matches ? 'pc' : innerWidth > 320 ? 'phone' : 'narrow-phone');

export const transcript = async (paneId: string): Promise<TimelineItem[]> =>
  (await apiGet<TranscriptResponse>(`/api/panes/${encodeURIComponent(paneId)}/transcript`)).items ?? [];
export const desk = (name: string): OrchestratorView => store.appState!.orchestrators.find((o) => o.name === name)!;
export const card = (paneId: string) => agentCards(store.appState).find((c) => c.pane.paneId === paneId)!;
/** Desk `name` with its to-do item `id` alone: what an item does is shot on a list of that one */
const oneTodo = (name: string, id: string): OrchestratorView => {
  const o = desk(name);
  return { ...o, todos: o.todos.filter((t) => t.id === id) };
};
export const todoShot = (id: string) => () => <Todos o={oneTodo('personal', id)} now={Date.now()} ask={noop} />;
/** `s` with orchestrator `name` changed by `f` */
export const withDesk = (s: AppState, name: string, f: (o: OrchestratorView) => OrchestratorView): AppState => ({
  ...s,
  orchestrators: s.orchestrators.map((o) => (o.name === name ? f(o) : o)),
});

export const $ = <T extends Element = HTMLElement>(sel: string): T | null => document.querySelector<T>(sel);
/** a shot's clip: `sel` alone (a menu, a dialog), the box it opened over hidden, which its round corners would show */
export const alone = (sel: string) => (): HTMLElement | null => {
  const e = $(sel);
  if (!e) return null;
  $('#shot')!.style.visibility = 'hidden';
  e.style.visibility = 'visible';
  return e;
};
/** the parts a `layout` shot has as boxes, each with shots of its own: a heading, the Desk's name, a row, the line that opens
 *  a topic's branches, words among the rows */
const PARTS =
  ':is(header, div:has(> #desk-panel-name), .agent-row, .desk-todo, [data-pick], button:has([data-topic-mark], [data-branches]), [data-page], [data-sheet-note], #topics-list div > p, #desk-needs p)';
/** over Mantine's inline styles */
const css = (...rules: string[]): string => rules.map((r) => `${r} !important;`).join('');
/** `layout`'s style: a part is as tall as any other, whatever it holds, so the shot changes only as where they sit does. Its
 *  height is a sheet's row's least, so a long list still runs under Cancel, and by min and max, as a class's `h-…!` beats
 *  this `height`; its position is its own: a heading sticks */
export const BOXES = `
  ${PARTS} { ${css('display: block', 'flex: none', 'box-sizing: border-box', 'width: 100%', 'min-height: 48px', 'max-height: 48px', 'margin: 0', 'padding: 0', 'border: 1px solid #99a', 'border-radius: 0', 'overflow: hidden', 'color: transparent', 'background: #667')} }
  ${PARTS} *, ${PARTS}::before, ${PARTS}::after { ${css('visibility: hidden')} }`;
/** a shot's clip: the rows of a phone's sheet of topics, and the words over them, without what is around those (its tabs, Cancel) */
export const sheetRows = (): HTMLElement | null => {
  const sheet = $('.row-sheet-content');
  if (!sheet) return null;
  sheet.style.cssText = 'top: 0; bottom: auto; height: auto; padding: 0; border-radius: 0';
  for (const e of sheet.children)
    if (!e.matches('[data-sheet-note], :has([data-topic-mark], [data-branches])'))
      (e as HTMLElement).style.display = 'none';
  return sheet;
};
/** what `get` gives, once it gives something (a few seconds at most) */
export async function until<T>(get: () => T | null | undefined | false, what: string): Promise<T> {
  for (const t0 = performance.now(); ; await new Promise((r) => setTimeout(r, 20))) {
    const v = get();
    if (v) return v;
    if (performance.now() - t0 > 8000) throw new Error(`shots: no ${what}`);
  }
}
export const shown = (sel: string): Promise<HTMLElement> => until(() => $(sel), sel);
/** a tap on `sel`, then `then` shows */
export async function tap(sel: string, then: string): Promise<void> {
  (await shown(sel)).click();
  await shown(then);
}
export const blur = (): void => (document.activeElement as HTMLElement | null)?.blur();
/** a finger on `el` (a function sending `type` at `dx` px across from its middle as it is now: as it went down) */
function finger(el: HTMLElement): (type: string, dx?: number) => void {
  const r = el.getBoundingClientRect();
  return (type, dx = 0) => {
    const t = new Touch({
      identifier: 1,
      target: el,
      clientX: r.left + r.width / 2 + dx,
      clientY: r.top + r.height / 2,
    });
    el.dispatchEvent(
      new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        touches: type === 'touchend' ? [] : [t],
        changedTouches: [t],
      }),
    );
  };
}
/** `sel` swiped across by `part` of its width (left negative), in four moves, then lifted (`lift`) or held */
export async function swipe(sel: string, part: number, lift: boolean): Promise<void> {
  const el = await shown(sel);
  const send = finger(el),
    w = el.getBoundingClientRect().width;
  send('touchstart');
  for (let i = 1; i <= 4; i++) send('touchmove', (part * w * i) / 4);
  if (lift) send('touchend', part * w);
}
/** `sel` pressed long: held past swipe.ts's LONG_PRESS, then lifted */
export async function press(sel: string): Promise<void> {
  const send = finger(await shown(sel));
  send('touchstart');
  await new Promise((r) => setTimeout(r, LONG_PRESS + 100));
  send('touchend');
}
export const noop = (): void => {};
/** flaky-test (p2) blocked: on a permission, its screen (the fixture's) */
export const permission = (s: AppState): AppState => ({
  ...s,
  workspaces: s.workspaces.map((w) => ({
    ...w,
    tabs: w.tabs.map((t) => ({
      ...t,
      panes: t.panes.map((p) => (p.paneId === 'p2' ? { ...p, agent: { ...p.agent!, status: 'blocked' } } : p)),
    })),
  })),
});
export const deskActions = { clear: noop, stop: noop, reload: noop };

/** a chat log's items, as pane-view.ts has its engine draw them (`desk`: a Desk's, with its Reply and times; `typing`: its
 *  orchestrator at work) */
export function Chat({
  items,
  desk: isDesk = false,
  outbox = [],
  typing = null,
  compactions = [],
  deskName,
  line = null,
}: {
  items: TimelineItem[];
  desk?: boolean;
  outbox?: HeadlessOutgoing[];
  typing?: string | null;
  compactions?: HeadlessCompaction[];
  deskName?: string;
  line?: string | null;
}) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const log = createChatLog(el.current!, {
      desk: isDesk,
      reply: isDesk ? noop : undefined,
      todo: isDesk ? noop : undefined,
      answer: isDesk ? async () => true : undefined,
      undelivered: isDesk ? noop : undefined,
      interrupt: isDesk ? noop : undefined,
      clear: isDesk ? noop : undefined,
      deskName,
    });
    log.reset(items);
    log.outbox(outbox);
    log.compactions(compactions);
    log.typing(typing);
    log.line(line);
    return () => log.destroy();
  }, []);
  return <div ref={el} className="chat-log" data-chat="" />;
}
/** a Desk's chat: its dialogue (conversationItems), as the Desk shows it */
export const deskChat = async (
  paneId: string,
  pick: (items: TimelineItem[]) => TimelineItem[] = (x) => x,
): Promise<ReactNode> => <Chat desk items={pick(conversationItems(await transcript(paneId)))} />;
