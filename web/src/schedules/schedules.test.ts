import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import type { ConfigSchedule, ScheduleView } from '../types.ts';
import {
  clockTime,
  countText,
  daysText,
  fieldError,
  fieldsOf,
  newScheduleId,
  statusText,
  wakeExample,
  whenText,
} from './schedules.ts';

const sched = (f: Partial<ConfigSchedule> = {}): ConfigSchedule => ({
  id: 'x',
  label: '',
  enabled: true,
  at: '18:00',
  every: 0,
  days: [],
  between: null,
  tz: '',
  command: '',
  wakeOn: '',
  prompt: 'p',
  problem: '',
  ...f,
});

describe('daysText', () => {
  it.each([
    [[], 'every day'],
    [['sun', 'sat', 'fri', 'thu', 'wed', 'tue', 'mon'], 'every day'],
    [['fri', 'mon', 'tue', 'wed', 'thu'], 'weekdays'],
    [['sun', 'sat'], 'weekends'],
    [['wed', 'mon'], 'Mon, Wed'],
  ] as const)('says %j as %s', (days, want) => assert.equal(daysText([...days]), want));
});

describe('whenText', () => {
  it.each([
    ['18:00 · weekdays', { days: ['mon', 'tue', 'wed', 'thu', 'fri'] }],
    [
      'every 5 min · 09:00–19:00 · every day · Asia/Tokyo',
      { at: '', every: 5, between: ['09:00', '19:00'], tz: 'Asia/Tokyo' },
    ],
    ['every hour · every day', { at: '', every: 60 }],
    ['every 3 h · every day', { at: '', every: 180 }],
    ['every 90 min · every day', { at: '', every: 90 }],
    ['every day', { at: '', every: 0 }], // one the bridge can't run: no time to say
  ] as [string, Partial<ConfigSchedule>][])('says %s', (want, f) => assert.equal(whenText(sched(f)), want));
});

describe('statusText', () => {
  const now = new Date(2026, 10, 30, 10, 0).getTime();
  const t = (h: number, m = 0, d = 30) => new Date(2026, 10, d, h, m).getTime();
  const view = (nextAt: number | null, at: number, ok: boolean, text: string): ScheduleView => ({
    id: 'x',
    enabled: nextAt !== null,
    nextAt,
    last: { at, ok, text },
  });
  it.each([
    [
      'its problem first',
      sched({ problem: 'at: a time as HH:MM' }),
      undefined,
      { text: 'at: a time as HH:MM', failed: true },
    ],
    [
      'its command waiting for approval, off or not',
      sched({ enabled: false, command: 'gh pr list', pending: 'ab' }),
      undefined,
      { text: 'Its check command waits for your approval', failed: true },
    ],
    [
      'Off, whatever it did last',
      sched({ enabled: false }),
      view(null, t(9), false, 'f'),
      { text: 'Off', failed: false },
    ],
    ['Not run yet', sched(), undefined, { text: 'Not run yet', failed: false }],
    [
      'its last run, then its next',
      sched(),
      view(t(18), t(18, 0, 29), true, 'woke its Desk: its instruction'),
      { text: 'yesterday 18:00 · woke its Desk: its instruction · next today 18:00', failed: false },
    ],
    [
      'a failed last run, due now',
      sched(),
      view(t(9, 30), t(9, 29), false, 'its check failed: it exited with 1'),
      { text: 'today 09:29 · its check failed: it exited with 1 · due now', failed: true },
    ],
  ] as [string, ConfigSchedule, ScheduleView | undefined, { text: string; failed: boolean }][])(
    'says %s',
    (_, c, v, want) => {
      assert.deepEqual(statusText(c, v, now), want);
    },
  );
});

describe('countText', () => {
  const on = { id: 'on', enabled: true, nextAt: 1, last: null };
  const off = { id: 'off', enabled: false, nextAt: null, last: null };
  const failed = { ...on, id: 'f', last: { at: 1, ok: false, text: 'f' } };
  it.each([
    ['none', false, []],
    ['2 of 2', false, [on, { ...on, id: 'b' }]],
    ['1 of 2', false, [on, off]],
    ['0 of 1', false, [off]],
    ['2 of 3 / 1 failing', true, [failed, on, off]],
    ['2 of 3 / 2 failing', true, [failed, { ...failed, id: 'g' }, off]],
  ] as [string, boolean, ScheduleView[]][])('says %s', (text, failing, views) =>
    assert.deepEqual(countText(views), { text, failing }),
  );
});

describe('wakeExample', () => {
  it('writes no check’s wake-up as its head, then the instruction a line each', () => {
    assert.deepEqual(wakeExample('Evening summary', '18:00', null, ' Sum up.\nKeep it short. '), [
      '[yoicks] schedule "Evening summary" at 18:00',
      "[yoicks] the user's instruction for it: Sum up.",
      '[yoicks] | Keep it short.',
    ]);
  });

  it('writes a check’s new lines under its head', () => {
    assert.deepEqual(wakeExample('x', '09:05', 'new_lines', '').slice(0, 2), [
      '[yoicks] schedule "x" at 09:05: its check found 2 new lines',
      '[yoicks] > (a new line of its output)',
    ]);
  });

  it('writes a changed output in its head', () =>
    assert.match(wakeExample('x', '09:05', 'change', 'p')[0], /: its check gave a new output \(2 lines\)$/));
  it.each([
    ['an empty instruction as …', '', '…'],
    ['the instruction cut at 120 characters', '😀'.repeat(130), `${'😀'.repeat(120)}…`],
  ])('writes %s', (_, prompt, said) =>
    assert.equal(wakeExample('x', '09:05', null, prompt).at(-1), `[yoicks] the user's instruction for it: ${said}`),
  );
});

describe('clockTime', () => {
  // with or without its colon: a phone's number pad has none
  it.each([
    ['18:00', '18:00'],
    ['1800', '18:00'],
    [' 9:05 ', '09:05'],
    ['905', '09:05'],
    ['18', '18:00'],
    ['0', '00:00'],
    ['23.59', '23:59'],
    ['00:00', '00:00'],
  ])('reads %j as %s', (typed, want) => assert.equal(clockTime(typed), want));
  it.each(['', '24:00', '12:60', '7:5', '12345', '6:00 PM', '-1', '12:3'])('reads %j as no time', (typed) =>
    assert.equal(clockTime(typed), null),
  );
});

describe('fieldError', () => {
  const named = 'schedules.list[2].wake_on: change or new_lines';
  it('reads the schedule and field a save’s 400 names', () =>
    assert.deepEqual(fieldError(named), { at: 2, field: 'wake_on', text: 'change or new_lines' }));
  it.each(['schedules.list: at most 10 schedules per Desk', 'the file changed'])('reads no field in %j', (msg) =>
    assert.equal(fieldError(msg), null),
  );
});

it('newScheduleId makes ids the bridge takes', () => {
  for (let i = 0; i < 20; i++) assert.match(newScheduleId(), /^[a-z0-9][a-z0-9-]{0,31}$/);
});

describe('fieldsOf', () => {
  it('leaves out what only the bridge says (its problem, the command waiting)', () => {
    const { problem: _, ...want } = sched({ command: 'gh pr list' });
    assert.deepEqual(fieldsOf(sched({ problem: 'x', command: 'gh pr list', pending: 'ab' })), want);
  });
});
