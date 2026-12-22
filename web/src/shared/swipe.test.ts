import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { DONE_AT, type Gesture, gesture, LONG_PRESS, OPEN_AT, type Point, SLOP, swipeEnd } from './swipe.ts';

const at = (x: number, y: number, t = 0): Point => ({ x, y, t });
// what a touch from (0, 0) at 0 ms is after these points, read one at a time as the moves come
const read = (...pts: Point[]): Gesture => pts.reduce<Gesture>((g, p) => gesture(g, at(0, 0), p), 'still');

describe('gesture', () => {
  it.each<[string, Point[], Gesture]>([
    ['a finger within SLOP is still', [at(SLOP - 1, 0, 100)], 'still'],
    ['jitter within SLOP, both ways, is still', [at(5, 5, 100), at(-6, 7, 200)], 'still'],
    ['SLOP across is a swipe', [at(SLOP, 0, 50)], 'swipe'],
    ['SLOP to the left is a swipe', [at(-SLOP, 0, 50)], 'swipe'],
    ['SLOP down is a scroll', [at(0, SLOP, 50)], 'scroll'],
    ['up is a scroll', [at(0, -40, 50)], 'scroll'],
    ['twice as far across as down is a swipe', [at(20, 10, 50)], 'swipe'],
    ['less than twice as far across as down is a scroll', [at(20, 11, 50)], 'scroll'],
    ['45° is a scroll', [at(-12, -12, 50)], 'scroll'],
    ['a diagonal just past SLOP (10.3px) is a scroll', [at(9, 5, 50)], 'scroll'],
    ['a scroll that turns across stays a scroll', [at(0, 12, 30), at(80, 14, 60)], 'scroll'],
    ['a swipe that turns down stays a swipe', [at(12, 0, 30), at(14, 90, 60)], 'swipe'],
    ['a scroll held past LONG_PRESS stays a scroll', [at(0, 12, 30), at(0, 12, LONG_PRESS + 100)], 'scroll'],
    ['held still short of LONG_PRESS is still', [at(0, 0, LONG_PRESS - 1)], 'still'],
    ['held within SLOP for LONG_PRESS is a press', [at(3, 4, LONG_PRESS)], 'press'],
    ['a press that moves after stays a press', [at(2, 2, LONG_PRESS), at(60, 0, LONG_PRESS + 50)], 'press'],
    [
      'a scroll before LONG_PRESS is no press',
      [at(0, SLOP, LONG_PRESS - 100), at(0, SLOP, LONG_PRESS + 100)],
      'scroll',
    ],
    ['a swipe before LONG_PRESS is no press', [at(SLOP, 0, 200), at(SLOP, 0, LONG_PRESS + 100)], 'swipe'],
  ])('%s', (_, pts, want) => assert.equal(read(...pts), want));
});

describe('swipeEnd', () => {
  it.each<[string, number, number, ReturnType<typeof swipeEnd>]>([
    ['right at DONE_AT of its width is done', DONE_AT * 300, 300, 'done'],
    ['right short of DONE_AT goes back', DONE_AT * 300 - 1, 300, 'back'],
    ['left at OPEN_AT opens its actions', -OPEN_AT, 300, 'open'],
    ['left short of OPEN_AT goes back', -OPEN_AT + 1, 300, 'back'],
    ['no move goes back', 0, 300, 'back'],
    ['a row of no width is never done', 0, 0, 'back'],
  ])('a swipe let go %s', (_, off, width, want) => assert.equal(swipeEnd(off, width), want));
});
