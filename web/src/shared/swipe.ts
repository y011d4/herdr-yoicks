/**
 * swipe.ts — a finger on a row (a to-do item's: todos/Todos.tsx) read as what it does, from where and when it went down and
 * where it is now. Pure: no DOM.
 */

/** Under this (px) from where it went down a finger is still; past it the touch is a swipe or the list's scroll. */
export const SLOP = 10;
/** Held still this long (ms): a long press. */
export const LONG_PRESS = 500;
/** Let go right past this part of its row's width: Done. */
export const DONE_AT = 0.35;
/** Let go left past this (px): its actions stay uncovered. */
export const OPEN_AT = 40;

/** A touch's point (CSS px) and its time (ms, an event's timeStamp). */
export interface Point {
  x: number;
  y: number;
  t: number;
}

/** What a touch is: still undecided (a tap, so far), a swipe across its row, the list's scroll, a long press. */
export type Gesture = 'still' | 'swipe' | 'scroll' | 'press';

/** What a touch that went down at `from`, `was` until now, is at `at`: decided once, then it stays. Past SLOP it is a swipe
 *  when it went at least twice as far across as up or down, else the list's scroll (the vertical wins a diagonal); held
 *  within SLOP for LONG_PRESS, a long press. */
export function gesture(was: Gesture, from: Point, at: Point): Gesture {
  if (was !== 'still') return was;
  const dx = Math.abs(at.x - from.x),
    dy = Math.abs(at.y - from.y);
  if (Math.hypot(dx, dy) >= SLOP) return dx >= 2 * dy ? 'swipe' : 'scroll';
  return at.t - from.t >= LONG_PRESS ? 'press' : 'still';
}

/** Where a swipe that let go with its row moved `off` px (right positive) leaves a row `width` px wide: done, right past
 *  DONE_AT of its width; open (its actions uncovered), left past OPEN_AT; else back where it was. */
export function swipeEnd(off: number, width: number): 'done' | 'open' | 'back' {
  return off > 0 && off >= DONE_AT * width ? 'done' : off <= -OPEN_AT ? 'open' : 'back';
}
