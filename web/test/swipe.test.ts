import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { DONE_AT, gesture, LONG_PRESS, OPEN_AT, SLOP, swipeEnd, type Gesture, type Point } from '../src/swipe.ts';

const at = (x: number, y: number, t = 0): Point => ({ x, y, t });
// what a touch from (0, 0) at 0 ms is after these points, read one at a time as the moves come
const read = (...pts: Point[]): Gesture => pts.reduce<Gesture>((g, p) => gesture(g, at(0, 0), p), 'still');

describe('swipe.ts', () => {
  it('a finger within SLOP is still, a tap so far; past it, across is a swipe and down a scroll', () => {
    assert.equal(read(at(SLOP - 1, 0, 100)), 'still');
    assert.equal(read(at(5, 5, 100), at(-6, 7, 200)), 'still', 'jitter, both ways');
    assert.equal(read(at(SLOP, 0, 50)), 'swipe');
    assert.equal(read(at(-SLOP, 0, 50)), 'swipe', 'left too');
    assert.equal(read(at(0, SLOP, 50)), 'scroll');
    assert.equal(read(at(0, -40, 50)), 'scroll', 'up too');
  });

  it('a diagonal is the scroll: a swipe only goes at least twice as far across as up or down', () => {
    assert.equal(read(at(20, 10, 50)), 'swipe', 'twice: a swipe');
    assert.equal(read(at(20, 11, 50)), 'scroll');
    assert.equal(read(at(-12, -12, 50)), 'scroll', 'at 45°');
    assert.equal(read(at(9, 5, 50)), 'scroll', 'past SLOP (10.3px), not clear');
  });

  it('decided once: a scroll that turns across stays a scroll, a swipe that turns down stays a swipe', () => {
    assert.equal(read(at(0, 12, 30), at(80, 14, 60)), 'scroll');
    assert.equal(read(at(12, 0, 30), at(14, 90, 60)), 'swipe');
    assert.equal(read(at(0, 12, 30), at(0, 12, LONG_PRESS + 100)), 'scroll', 'held after: no press');
  });

  it('held within SLOP for LONG_PRESS is a press, which a move after it leaves a press; a move before it cancels it', () => {
    assert.equal(read(at(0, 0, LONG_PRESS - 1)), 'still');
    assert.equal(read(at(3, 4, LONG_PRESS)), 'press');
    assert.equal(read(at(2, 2, LONG_PRESS), at(60, 0, LONG_PRESS + 50)), 'press', 'a press stays one');
    assert.equal(read(at(0, SLOP, LONG_PRESS - 100), at(0, SLOP, LONG_PRESS + 100)), 'scroll', 'moved first: no press');
    assert.equal(read(at(SLOP, 0, 200), at(SLOP, 0, LONG_PRESS + 100)), 'swipe');
  });

  it('let go: right past DONE_AT of its width is done, left past OPEN_AT opens its actions, else back', () => {
    assert.equal(swipeEnd(DONE_AT * 300, 300), 'done');
    assert.equal(swipeEnd(DONE_AT * 300 - 1, 300), 'back');
    assert.equal(swipeEnd(-OPEN_AT, 300), 'open');
    assert.equal(swipeEnd(-OPEN_AT + 1, 300), 'back');
    assert.equal(swipeEnd(0, 300), 'back');
    assert.equal(swipeEnd(0, 0), 'back', 'a row of no width: never done');
  });
});
