/**
 * blocked-prompts.ts — what a blocked agent waits on, for its row (ui/Dashboard.tsx's AgentRow) and its notice in the Desk's
 * chat (ui/ChatLog.tsx's WorkerAsks): the menu on its screen (prompt.ts's parsePrompt, promptIdentity), read only for a
 * blocked pane one of them shows (`usePrompt`), as it turns blocked
 * and every READ_EVERY while it stays so and the page is in view; never another pane's. A pane the State no longer has
 * blocked is dropped, so its next wait starts afresh. A read that lands while a finger is down is drawn once it lifts, as
 * a list of agents holds still (`drawn`). `answer` presses an option as the answer panel does (`pressOption`,
 * ui/PromptPanel.tsx's too): the row then says what was answered until the State moves it, a read shows another prompt
 * (the next question), or one READ_EVERY on still shows that one (the press didn't take: its buttons again).
 */
import { useEffect, useSyncExternalStore } from 'react';
import { apiGet, apiPost } from './api.ts';
import { showToast } from './notify.ts';
import { parsePrompt, promptIdentity, stripAnsi, type PromptOption } from './prompt.ts';
import { findPane, subscribe } from './store.ts';
import type { ReadResponse } from './types.ts';

export const READ_EVERY = 5000;

export interface RowPrompt { id: string; question: string; options: PromptOption[]; answered?: string; at?: number }

/** A row's prompt from its pane's screen (ANSI): only one with a question, as bare Yes/No buttons wouldn't say what they
 *  answer (null: the row as it is, its drawer the way to answer). */
export function rowPrompt(ansi: string): RowPrompt | null {
  const s = stripAnsi(ansi);
  const p = parsePrompt(s);
  return p?.question ? { id: promptIdentity(s), question: p.question, options: p.options } : null;
}

/** Its options a tap answers, the first two on the row and the rest in its menu: one that allows for good (don't ask
 *  again, this session) only there. None that asks for typing (Type something., Chat about this: Type an answer…, its
 *  drawer), of a multi-select (a digit only ticks one there) or past 9 (a digit answers it: CLAUDE.md). */
export function rowOptions(options: PromptOption[]): [PromptOption[], PromptOption[]] {
  const ok = options.filter((o) => +o.send <= 9 && !/^(\[.\] |Type something|Chat about this)/i.test(o.label));
  const row = ok.filter((o) => !/don.t ask again|this session/i.test(o.label)).slice(0, 2);
  return [row, ok.filter((o) => !row.includes(o))];
}

/** Presses option `send` of prompt `id` on pane `paneId`'s screen: its digit, one keystroke that picks and submits it
 *  (CLAUDE.md), which the bridge presses only into that prompt (else a 409 prompt_changed). Null for one no digit answers. */
export function pressOption(paneId: string, send: string, id: string): Promise<unknown> | null {
  const n = +send;
  return id && n >= 1 && n <= 9 ? apiPost(`/api/panes/${encodeURIComponent(paneId)}/input`, { press: String(n), expect_prompt: id }) : null;
}

const prompts = new Map<string, RowPrompt | null>(); // a pane's last read (null: nothing a row offers)
const shown = new Map<string, number>(); // the rows showing each blocked pane
const reading = new Set<string>();
const fns = new Set<() => void>();
// What the rows draw: the reads as they land, but none while a finger is down (a row's part replaced under it would lose
// the touch's end, as a list's State is held: Dashboard.tsx's useHeldState), then on the macrotask after it lifts.
let drawn = new Map(prompts);
let touching = false;
const tell = (): void => { if (touching) return; drawn = new Map(prompts); fns.forEach((f) => f()); };
const lift = (e: TouchEvent): void => { if (!e.touches.length) { touching = false; setTimeout(tell, 0); } };
addEventListener('touchstart', () => { touching = true; }, { capture: true, passive: true });
addEventListener('touchend', lift, true);
addEventListener('touchcancel', lift, true);
const listen = (f: () => void): (() => void) => { fns.add(f); return () => fns.delete(f); };
const blocked = (id: string): boolean => findPane(id)?.pane?.agent?.status === 'blocked';
let timer: ReturnType<typeof setInterval> | undefined;

subscribe(() => { for (const id of prompts.keys()) if (!blocked(id)) { prompts.delete(id); drawn.delete(id); } });

export async function read(paneId: string): Promise<void> {
  if (reading.has(paneId) || !blocked(paneId)) return; // a row held under a finger may still draw it blocked
  reading.add(paneId);
  try {
    const d = await apiGet<ReadResponse>(`/api/panes/${encodeURIComponent(paneId)}/read?source=visible&format=ansi`);
    if (!blocked(paneId)) return;
    const p = rowPrompt(d.ansi ?? d.text ?? '');
    const was = prompts.get(paneId);
    prompts.set(paneId, was?.answered && (!p || (p.id === was.id && Date.now() - was.at! < READ_EVERY)) ? was : p);
    tell();
  } catch { /* the last read stays */ } finally { reading.delete(paneId); }
}

/** Pane `paneId`'s prompt while it is `isBlocked`, read as long as a row shows it. */
export function usePrompt(paneId: string, isBlocked: boolean): RowPrompt | null {
  useEffect(() => {
    if (!isBlocked) return;
    shown.set(paneId, (shown.get(paneId) ?? 0) + 1);
    void read(paneId);
    timer ??= setInterval(() => { if (!document.hidden) for (const id of shown.keys()) void read(id); }, READ_EVERY);
    return () => {
      const n = shown.get(paneId)! - 1;
      if (n) shown.set(paneId, n);
      else shown.delete(paneId);
      if (!shown.size) { clearInterval(timer); timer = undefined; }
    };
  }, [paneId, isBlocked]);
  const p = useSyncExternalStore(listen, () => drawn.get(paneId) ?? null);
  return isBlocked ? p : null;
}

/** Answers `p` on pane `paneId` with option `o`; the row says so at once (no second tap), and again offers its buttons
 *  if the press fails (a changed prompt: read anew). */
export async function answer(paneId: string, p: RowPrompt, o: PromptOption): Promise<void> {
  if (prompts.get(paneId)?.answered) return;
  const post = pressOption(paneId, o.send, p.id);
  if (!post) return;
  const mine = { ...p, answered: o.label, at: Date.now() };
  prompts.set(paneId, mine);
  tell();
  try { await post; } catch (err) {
    if (prompts.get(paneId) === mine) { prompts.set(paneId, p); tell(); }
    if ((err as { code?: string }).code !== 'prompt_changed') showToast('Send failed', (err as Error).message);
    else { showToast('Prompt changed', 'The prompt updated before your tap was sent — try again.'); void read(paneId); }
  }
}
