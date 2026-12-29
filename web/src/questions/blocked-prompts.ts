/**
 * blocked-prompts.ts — what a blocked agent waits on, read off its screen: for its row (desk/AgentRow.tsx's AgentRow) and its
 * card in the Desk's chat (QuestionCard.tsx) where its transcript has no question (questions.ts: a permission, a Codex pane,
 * no transcript on this host). The menu on its screen (prompt.ts's parsePrompt, promptIdentity), read only for a blocked
 * pane one of them shows (`usePrompt`), as it turns blocked and every READ_EVERY while it stays so and the page is in view.
 * A pane the State no longer has blocked is dropped, so its next wait starts afresh. A read that lands while a finger is
 * down is drawn once it lifts, as a list of agents holds still (`drawn`; questions.ts's reads too: `held`).
 */
import { useEffect, useSyncExternalStore } from 'react';
import { apiGet, apiPost } from '../shared/api.ts';
import { findPane, subscribe } from '../shared/store.ts';
import type { ReadResponse } from '../types.ts';
import { type PromptOption, parsePrompt, promptIdentity, stripAnsi } from './prompt.ts';

const READ_EVERY = 5000;

export interface RowPrompt {
  id: string;
  question: string;
  options: PromptOption[];
}

/** A row's prompt from its pane's screen (ANSI): only one with a question, as bare Yes/No buttons wouldn't say what they
 *  answer (null: the row as it is, its drawer the way to answer). */
export function rowPrompt(ansi: string): RowPrompt | null {
  const s = stripAnsi(ansi);
  const p = parsePrompt(s);
  return p?.question ? { id: promptIdentity(s), question: p.question, options: p.options } : null;
}

/** Whether prompt `p` is an AskUserQuestion's tab (its Chat about this), not a permission. */
export const isQuestion = (p: RowPrompt): boolean => p.options.some((o) => /^Chat about this/i.test(o.label));

/** Presses option `send` of prompt `id` on pane `paneId`'s screen: its digit, one keystroke that picks and submits it
 *  (CLAUDE.md), which the bridge presses only into that prompt (else a 409 prompt_changed). Null for one no digit answers. */
export function pressOption(paneId: string, send: string, id: string): Promise<unknown> | null {
  const n = +send;
  return id && n >= 1 && n <= 9
    ? apiPost(`/api/panes/${encodeURIComponent(paneId)}/input`, { press: String(n), expect_prompt: id })
    : null;
}

const prompts = new Map<string, RowPrompt | null>(); // a pane's last read (null: nothing a row offers)
const shown = new Set<{ paneId: string; behind?: () => boolean }>(); // the rows showing a blocked pane
const reading = new Set<string>();
const fns = new Set<() => void>();
// What the rows draw: the reads as they land, but none while a finger is down (a row's part replaced under it would lose
// the touch's end, as a list's State is held: AgentRow.tsx's useHeldState), then on the macrotask after it lifts.
let drawn = new Map(prompts);
let touching = false;
let pressed: EventTarget | null = null; // what the touch began on
const lifted = new Set<() => void>();
/** Whether a finger is down; if so, `then` runs on the macrotask after the last one lifts. A touch whose element is gone
 *  (a card or row drawn away under it) never ends here (its touchend goes to the detached node): nothing left to hold. */
export function held(then: () => void): boolean {
  if (touching && pressed instanceof Node && !pressed.isConnected) touching = false;
  if (touching) lifted.add(then);
  return touching;
}
const lift = (e: TouchEvent): void => {
  if (e.touches.length) return;
  touching = false;
  setTimeout(() => {
    if (touching) return;
    const fs = [...lifted];
    lifted.clear();
    fs.forEach((f) => f());
  }, 0);
};
addEventListener(
  'touchstart',
  (e) => {
    touching = true;
    pressed = e.target;
  },
  { capture: true, passive: true },
);
addEventListener('touchend', lift, true);
addEventListener('touchcancel', lift, true);
const tell = (): void => {
  if (held(tell)) return;
  drawn = new Map(prompts);
  fns.forEach((f) => f());
};
const listen = (f: () => void): (() => void) => {
  fns.add(f);
  return () => fns.delete(f);
};
const blocked = (id: string): boolean => findPane(id)?.pane?.agent?.status === 'blocked';
let timer: ReturnType<typeof setInterval> | undefined;

subscribe(() => {
  for (const id of prompts.keys())
    if (!blocked(id)) {
      prompts.delete(id);
      drawn.delete(id);
    }
});

export async function read(paneId: string): Promise<void> {
  if (reading.has(paneId) || !blocked(paneId)) return; // a row held under a finger may still draw it blocked
  reading.add(paneId);
  try {
    const d = await apiGet<ReadResponse>(`/api/panes/${encodeURIComponent(paneId)}/read?source=visible&format=ansi`);
    if (!blocked(paneId)) return;
    prompts.set(paneId, rowPrompt(d.ansi ?? d.text ?? ''));
    tell();
  } catch {
    /* the last read stays */
  } finally {
    reading.delete(paneId);
  }
}

/** Pane `paneId`'s prompt while it is `isBlocked`, read as long as a row shows it (`behind`: useQuestion's). */
export function usePrompt(paneId: string, isBlocked: boolean, behind?: () => boolean): RowPrompt | null {
  useEffect(() => {
    if (!isBlocked) return;
    const it = { paneId, behind };
    shown.add(it);
    void read(paneId);
    timer ??= setInterval(() => {
      if (!document.hidden) for (const s of shown) if (!s.behind?.()) void read(s.paneId);
    }, READ_EVERY);
    return () => {
      shown.delete(it);
      if (!shown.size) {
        clearInterval(timer);
        timer = undefined;
      }
    };
  }, [paneId, isBlocked]);
  const p = useSyncExternalStore(listen, () => drawn.get(paneId) ?? null);
  return isBlocked ? p : null;
}
