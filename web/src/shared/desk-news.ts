/**
 * desk-news.ts — what a State tells of a Desk that the one before it didn't, for its sound (sound.ts's playNews, from
 * app/routing.tsx): a question opened, a turn ended. Each names the Desks, of those the State before had (a Desk new to it
 * brings its state along). Pure: no DOM, no store. A to-do item added is todos.ts's addedTodos.
 */
import type { AppState, HeadlessView } from '../types.ts';

type Desks = Map<string, HeadlessView | undefined>;
const desks = (s: AppState | null): Desks => new Map((s?.orchestrators ?? []).map((o) => [o.name, o.headless]));
const named = (
  prev: AppState | null,
  next: AppState,
  news: (was: HeadlessView, now: HeadlessView) => boolean,
): string[] => {
  const had = desks(prev);
  return [...desks(next)]
    .filter(([name, now]) => {
      const was = had.get(name);
      return was && now && news(was, now);
    })
    .map(([name]) => name);
};

/** The Desks whose question (AskUserQuestion) is new: none that was open or put off before, by its id or, asked again
 *  (a new id), by its questions. */
export const askedQuestions = (prev: AppState | null, next: AppState): string[] =>
  named(prev, next, (was, now) => {
    const p = now.pending;
    const before = [...(was.pending ? [was.pending] : []), ...(was.deferred ?? [])];
    return !!p && !before.some((q) => q.id === p.id || JSON.stringify(q.questions) === JSON.stringify(p.questions));
  });

/** The Desks with a turn ended since (completionSeq up: an interrupted turn or a /compact counts none; it goes on across
 *  restarts and Clear). Several ended between two States are one. */
export const endedTurns = (prev: AppState | null, next: AppState): string[] =>
  named(prev, next, (was, now) => now.completionSeq > was.completionSeq);
