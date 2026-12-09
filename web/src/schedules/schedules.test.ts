import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { clockTime, countText, daysText, fieldError, newScheduleId, statusText, wakeExample, whenText } from './schedules.ts';
import type { ConfigSchedule, ScheduleView } from '../types.ts';

const sched = (f: Partial<ConfigSchedule> = {}): ConfigSchedule =>
  ({ id: 'x', label: '', enabled: true, at: '18:00', every: 0, days: [], between: null, tz: '', command: '', wakeOn: '', prompt: 'p', problem: '', ...f });

describe('daysText', () => {
  for (const [days, want] of [[[], 'every day'], [['sun', 'sat', 'fri', 'thu', 'wed', 'tue', 'mon'], 'every day'],
    [['fri', 'mon', 'tue', 'wed', 'thu'], 'weekdays'], [['sun', 'sat'], 'weekends'], [['wed', 'mon'], 'Mon, Wed']] as const) {
    it(`says ${JSON.stringify(days)} as ${want}`, () => assert.equal(daysText([...days]), want));
  }
});

describe('whenText', () => {
  for (const [f, want] of [
    [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'] }, '18:00 · weekdays'],
    [{ at: '', every: 5, between: ['09:00', '19:00'], tz: 'Asia/Tokyo' }, 'every 5 min · 09:00–19:00 · every day · Asia/Tokyo'],
    [{ at: '', every: 60 }, 'every hour · every day'],
    [{ at: '', every: 180 }, 'every 3 h · every day'],
    [{ at: '', every: 90 }, 'every 90 min · every day'],
    [{ at: '', every: 0 }, 'every day'], // one the bridge can't run: no time to say
  ] as [Partial<ConfigSchedule>, string][]) {
    it(`says ${want}`, () => assert.equal(whenText(sched(f)), want));
  }
});

describe('statusText', () => {
  const now = new Date(2026, 10, 30, 10, 0).getTime();
  const t = (h: number, m = 0, d = 30) => new Date(2026, 10, d, h, m).getTime();
  for (const [name, c, v, want] of [
    ['its problem first', sched({ problem: 'at: a time as HH:MM' }), undefined, { text: 'at: a time as HH:MM', failed: true }],
    ['Off, whatever it did last', sched({ enabled: false }), { id: 'x', enabled: false, nextAt: null, last: { at: t(9), ok: false, text: 'f' } }, { text: 'Off', failed: false }],
    ['Not run yet', sched(), undefined, { text: 'Not run yet', failed: false }],
    ['its last run, then its next', sched(), { id: 'x', enabled: true, nextAt: t(18), last: { at: t(18, 0, 29), ok: true, text: 'woke its Desk: its instruction' } },
      { text: 'yesterday 18:00 · woke its Desk: its instruction · next today 18:00', failed: false }],
    ['a failed last run, due now', sched(), { id: 'x', enabled: true, nextAt: t(9, 30), last: { at: t(9, 29), ok: false, text: 'its check failed: it exited with 1' } },
      { text: 'today 09:29 · its check failed: it exited with 1 · due now', failed: true }],
  ] as [string, ConfigSchedule, ScheduleView | undefined, { text: string; failed: boolean }][]) {
    it(`says ${name}`, () => assert.deepEqual(statusText(c, v, now), want));
  }
});

describe('countText', () => {
  const on = { id: 'on', enabled: true, nextAt: 1, last: null };
  const off = { id: 'off', enabled: false, nextAt: null, last: null };
  const failed = { ...on, id: 'f', last: { at: 1, ok: false, text: 'f' } };
  for (const [views, want] of [
    [[], { text: 'none', failing: false }],
    [[on, { ...on, id: 'b' }], { text: '2 of 2', failing: false }],
    [[on, off], { text: '1 of 2', failing: false }],
    [[off], { text: '0 of 1', failing: false }],
    [[failed, on, off], { text: '2 of 3 / 1 failing', failing: true }],
    [[failed, { ...failed, id: 'g' }, off], { text: '2 of 3 / 2 failing', failing: true }],
  ] as [ScheduleView[], { text: string; failing: boolean }][]) {
    it(`says ${want.text}`, () => assert.deepEqual(countText(views), want));
  }
});

describe('wakeExample', () => {
  it('writes no check’s wake-up as its head, then the instruction a line each', () => {
    assert.deepEqual(wakeExample('Evening summary', '18:00', null, ' Sum up.\nKeep it short. '),
      ['[yoicks] schedule "Evening summary" at 18:00', "[yoicks] the user's instruction for it: Sum up.", '[yoicks] | Keep it short.']);
  });

  it('writes a check’s new lines under its head', () => {
    assert.deepEqual(wakeExample('x', '09:05', 'new_lines', '').slice(0, 2), ['[yoicks] schedule "x" at 09:05: its check found 2 new lines', '[yoicks] > (a new line of its output)']);
  });

  it('writes a changed output in its head', () => {
    assert.match(wakeExample('x', '09:05', 'change', 'p')[0], /: its check gave a new output \(2 lines\)$/);
  });

  it('writes an empty instruction as …', () => {
    assert.equal(wakeExample('x', '09:05', null, '').at(-1), "[yoicks] the user's instruction for it: …");
  });

  it('cuts the instruction at 120 characters', () => {
    assert.equal(wakeExample('x', '09:05', null, '😀'.repeat(130)).at(-1), `[yoicks] the user's instruction for it: ${'😀'.repeat(120)}…`);
  });
});

describe('clockTime', () => {
  // with or without its colon: a phone's number pad has none
  for (const [typed, want] of [['18:00', '18:00'], ['1800', '18:00'], [' 9:05 ', '09:05'], ['905', '09:05'], ['18', '18:00'], ['0', '00:00'],
    ['23.59', '23:59'], ['00:00', '00:00']] as const) {
    it(`reads "${typed}" as ${want}`, () => assert.equal(clockTime(typed), want));
  }
  for (const typed of ['', '24:00', '12:60', '7:5', '12345', '6:00 PM', '-1', '12:3']) {
    it(`reads "${typed}" as no time`, () => assert.equal(clockTime(typed), null));
  }
});

describe('fieldError', () => {
  it('reads the schedule and the field a save’s 400 names', () => {
    assert.deepEqual(fieldError('schedules.list[2].wake_on: change or new_lines'), { at: 2, field: 'wake_on', text: 'change or new_lines' });
  });

  for (const message of ['schedules.list: at most 10 schedules per Desk', 'the file changed']) {
    it(`reads no field in "${message}"`, () => assert.equal(fieldError(message), null));
  }
});

it('newScheduleId makes ids the bridge takes', () => {
  for (let i = 0; i < 20; i++) assert.match(newScheduleId(), /^[a-z0-9][a-z0-9-]{0,31}$/);
});
