/**
 * questions.ts — a blocked worker's question, for its card in the Desk's chat (QuestionCard.tsx) and its row
 * (desk/AgentRow.tsx's AgentRow). The AskUserQuestion its transcript has open (GET /api/panes/:id/question): read only for a
 * blocked pane a card or a row shows (`useQuestion`), as it turns blocked and every READ_EVERY while it stays so and the
 * page is in view. A first read that finds none is made again READ_SOON on before it counts (herdr may call a pane blocked
 * a moment before Claude Code writes the question's line); none then (a permission, a Codex pane, no transcript on this
 * host) is `{id: ''}`: the card reads the screen instead (blocked-prompts.ts). A read that lands while a finger is down is
 * drawn once it lifts, as blocked-prompts.ts's (`drawn`).
 * Each card's own state (`useCard`: open, the question on show, what each was given, Chat about this, an answer on its
 * way), by pane and question, and whether its card was drawn at the chat's end (`atChatEnd`), live in module Maps, so a
 * State push, a redraw or the chat drawn anew keeps them; a pane the State no longer has blocked loses them.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { apiGet } from '../shared/api.ts';
import { findPane, subscribe } from '../shared/store.ts';
import type { QuestionResponse } from '../types.ts';
import { held } from './blocked-prompts.ts';

export const READ_EVERY = 10_000;
export const READ_SOON = 1500;

const asked = new Map<string, QuestionResponse>(); // a pane's last read ({id: ''}: none)
const shown = new Set<{ paneId: string; behind?: () => boolean }>(); // the cards showing a blocked pane
const reading = new Set<string>();
const fns = new Set<() => void>();
let drawn = new Map(asked); // the reads the cards and rows draw: none while a finger is down (blocked-prompts.ts's held)
const tell = (): void => {
  if (!held(tell)) drawn = new Map(asked);
  fns.forEach((f) => f());
};
const listen = (f: () => void): (() => void) => {
  fns.add(f);
  return () => fns.delete(f);
};
const blocked = (id: string): boolean => findPane(id)?.pane?.agent?.status === 'blocked';
let timer: ReturnType<typeof setInterval> | undefined;

/** What a panel has of one question: a single choice's tapped option or a multiSelect's checked ones, whether its
 *  "Type something." is open, and what is typed in it. One per question, so going back to it finds it as it was left. */
export interface Draft {
  picked: string[];
  typing: boolean;
  own: string;
}
/** A card's own state. `drafts`/`notes`: what each question was given (notes: a preview's); `chatting`/`chat`: its Chat about
 *  this (a permission's: its No's field and what it says); `sending`: an answer on its way; `sent`: what was answered, said until
 *  the State moves the worker on. */
interface CardState {
  open: boolean;
  step: number;
  drafts: Draft[];
  notes: string[];
  chatting: boolean;
  chat: string;
  sending: boolean;
  sent: string;
}
const cards = new Map<string, CardState>(); // by `<pane>\n<question id>` (a screen's: its prompt's identity)
const atEnd = new Set<string>(); // the panes whose card was drawn at the end of their Desk's chat

subscribe(() => {
  let gone = false;
  for (const m of [asked, atEnd]) for (const id of m.keys()) if (!blocked(id)) gone = m.delete(id);
  for (const k of cards.keys()) if (!blocked(k.slice(0, k.indexOf('\n')))) gone = cards.delete(k);
  if (gone) tell();
});

/** Reads pane `paneId`'s question now (again after a refused answer: `again`, whatever it had). */
export async function readQuestion(paneId: string, again = false): Promise<void> {
  if (reading.has(paneId) || !blocked(paneId)) return;
  reading.add(paneId);
  let soon = false;
  try {
    const q = await apiGet<QuestionResponse>(`/api/panes/${encodeURIComponent(paneId)}/question`);
    if (!blocked(paneId)) return;
    const was = asked.get(paneId);
    soon = !q.id && !was && !again;
    if (!soon && (was?.id !== q.id || again)) {
      asked.set(paneId, q.id ? q : { id: '' });
      tell();
    }
  } catch {
    // a failed read: the screen's, unless a question was read
    if (!asked.has(paneId)) {
      asked.set(paneId, { id: '' });
      tell();
    }
  } finally {
    reading.delete(paneId);
  }
  if (soon)
    setTimeout(() => {
      if (!asked.has(paneId)) void readQuestion(paneId, true);
    }, READ_SOON);
}

/** Pane `paneId`'s question while it is `isBlocked`, read as long as a card shows it, only once while that is `behind`
 *  (a closed drawer's: shared/SideDrawer.tsx); null before the first read counts. */
export function useQuestion(paneId: string, isBlocked: boolean, behind?: () => boolean): QuestionResponse | null {
  useEffect(() => {
    if (!isBlocked) return;
    const it = { paneId, behind };
    shown.add(it);
    void readQuestion(paneId);
    timer ??= setInterval(() => {
      if (!document.hidden) for (const s of shown) if (!s.behind?.()) void readQuestion(s.paneId);
    }, READ_EVERY);
    return () => {
      shown.delete(it);
      if (!shown.size) {
        clearInterval(timer);
        timer = undefined;
      }
    };
  }, [paneId, isBlocked]);
  const q = useSyncExternalStore(listen, () => drawn.get(paneId) ?? null);
  return isBlocked ? q : null;
}

const fresh = (n: number): CardState => ({
  open: false,
  step: 0,
  drafts: Array.from({ length: n }, () => ({ picked: [], typing: false, own: '' })),
  notes: Array<string>(n).fill(''),
  chatting: false,
  chat: '',
  sending: false,
  sent: '',
});

/** The card of question `id` (`n` questions) on pane `paneId`, and its change, kept across redraws. */
export function useCard(paneId: string, id: string, n: number): [CardState, (patch: Partial<CardState>) => void] {
  const key = `${paneId}\n${id}`;
  const c = useSyncExternalStore(listen, () => cards.get(key)) ?? fresh(n);
  return [
    c,
    (patch) => {
      if (!blocked(paneId)) return; // gone meanwhile (a reply after the State moved it on): nothing to keep
      cards.set(key, { ...(cards.get(key) ?? fresh(n)), ...patch });
      tell();
    },
  ];
}

/** Whether pane `paneId`'s card is at the end of its Desk's chat (`drawn`: it is drawn there now). Once there it stays until
 *  the wait is over, so a notice coming in later doesn't move a card being answered (its focus would go). Under its notice it
 *  is only while the chat has that notice: one gone (a Clear, a fresh session) leaves the card at the end, never nowhere. */
export function atChatEnd(paneId: string, drawn = false): boolean {
  if (drawn) atEnd.add(paneId);
  return atEnd.has(paneId);
}
