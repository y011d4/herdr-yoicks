import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import type { AppState, OrchestratorView, TodoItem } from '../types.ts';
import {
  actionLabel,
  addedTodos,
  dayAt,
  dueLabel,
  linkLabel,
  localInput,
  nextMorning,
  snoozeChoices,
  splitTodos,
  type TodoAction,
  todoDue,
  todoRequest,
  UNDO_WINDOW,
  whenLabel,
} from './todos.ts';

const at = (d: string): number => new Date(d).getTime(); // local time, as the labels are
const NOW = at('2026-11-27T12:00:00');
const item = (id: string, due: number | null = null, createdAt = NOW - 60_000): TodoItem => ({
  id,
  text: id,
  agent: null,
  url: null,
  due,
  createdAt,
  note: null,
  topic: null,
  source: null,
});

describe('splitTodos', () => {
  it('splits the items to do now (come due at its time) from the ones due later (soonest first)', () => {
    const { now, later } = splitTodos(
      [item('a'), item('b', at('2026-11-28T09:00:00')), item('c', NOW), item('d', at('2026-11-27T18:00:00'))],
      NOW,
    );
    assert.deepEqual(
      [now.map((i) => i.id), later.map((i) => i.id)],
      [
        ['a', 'c'],
        ['d', 'b'],
      ],
    );
  });

  it('has the first added first, or the last, one come due too; those due later the same either way; the list it is given stays as it is', () => {
    const later = at('2026-11-28T09:00:00');
    const items = [item('a', NOW, 1), item('b', later, 2), item('c', null, 3), item('d', later, 4), item('e', null, 5)];
    items.push(item('f', null, 0)); // reworded or not, it goes by its createdAt, not its place
    const ids = (l: TodoItem[]): string => l.map((i) => i.id).join('');
    const [oldest, newest] = [splitTodos(items, NOW), splitTodos(items, NOW, true)];
    assert.deepEqual([oldest.now, oldest.later].map(ids), ['face', 'db']);
    assert.deepEqual([newest.now, newest.later].map(ids), ['ecaf', 'db']);
    assert.equal(ids(items), 'abcdef');
  });
});

describe('linkLabel', () => {
  it.each([
    ['https://github.com/o/r/pull/119', 'r#119'],
    ['https://github.com/o/r.js/pull/7/files?w=1#diff', 'r.js#7'],
  ])('names the GitHub PR %s by its repository and number', (url, want) => assert.equal(linkLabel(url), want));

  it.each([
    'https://github.com/o/r',
    'https://github.com/o/r/issues/7',
    'https://github.com/o/r/pull/x',
    'https://github.com/o/r/pull/0',
    'https://example.com/o/r/pull/7',
    'http://127.0.0.1:8390/x',
  ])('names any other http(s) link by its host, %s', (url) => assert.equal(linkLabel(url), new URL(url).host));

  it.each(['javascript:alert(1)', 'data:text/html,x', 'ftp://h/x', '/relative', 'not a url'])(
    'is no link for %s',
    (url) => assert.equal(linkLabel(url), null),
  );
});

describe('snoozeChoices', () => {
  it.each([
    [
      'in 1 and 3 hours to the minute, this evening, tomorrow morning',
      '2026-11-27T12:00:20',
      [
        'In 1 hour 2026-11-27T13:01',
        'In 3 hours 2026-11-27T15:01',
        'This evening 2026-11-27T18:00',
        'Tomorrow morning 2026-11-28T09:00',
      ],
    ],
    [
      'this evening while an hour ahead',
      '2026-11-27T17:00:00',
      [
        'In 1 hour 2026-11-27T18:00',
        'In 3 hours 2026-11-27T20:00',
        'This evening 2026-11-27T18:00',
        'Tomorrow morning 2026-11-28T09:00',
      ],
    ],
    [
      'no evening less than an hour ahead',
      '2026-11-27T17:01:00',
      ['In 1 hour 2026-11-27T18:01', 'In 3 hours 2026-11-27T20:01', 'Tomorrow morning 2026-11-28T09:00'],
    ],
    [
      'across midnight',
      '2026-11-30T23:30:00',
      ['In 1 hour 2026-12-01T00:30', 'In 3 hours 2026-12-01T02:30', 'Tomorrow morning 2026-12-01T09:00'],
    ],
    // 01:30, still up: "tomorrow 09:00" is in 7.5 hours, not in 31.5
    [
      "late at night, tomorrow morning that same day's, ahead of its evening",
      '2026-11-29T01:30:00',
      [
        'In 1 hour 2026-11-29T02:30',
        'In 3 hours 2026-11-29T04:30',
        'Tomorrow morning 2026-11-29T09:00',
        'This evening 2026-11-29T18:00',
      ],
    ],
  ])('offers %s', (_, now, want) =>
    assert.deepEqual(
      snoozeChoices(at(now)).map((c) => `${c.label} ${localInput(c.at)}`),
      want,
    ),
  );
});

describe('nextMorning', () => {
  it.each([
    ['2026-11-28T23:59:00', '2026-11-29T09:00'],
    ['2026-11-29T00:00:00', '2026-11-29T09:00'],
    ['2026-11-29T04:59:59', '2026-11-29T09:00'],
    ['2026-11-29T05:00:00', '2026-11-30T09:00'], // up early: the next day's
    ['2026-11-29T08:00:00', '2026-11-30T09:00'],
  ])('at %s is %s (before 05:00 that same day)', (now, want) => assert.equal(localInput(nextMorning(at(now))), want));
});

describe('whenLabel', () => {
  it.each([
    ['2026-11-29T09:00:00', 'Sun 11/29 09:00'],
    ['2026-12-01T00:05:00', 'Tue 12/1 00:05'],
  ])('writes %s out in full as %s', (t, want) => assert.equal(whenLabel(at(t)), want));
});

describe('dayAt', () => {
  it.each([
    ...['18:30', '18.30', '1830', ' 18:30 ', '１８：３０', '１８３０'].map((t) => [t, '18:30']),
    ['9:05', '09:05'],
    ['905', '09:05'],
    ['09:05', '09:05'],
    ['9', '09:00'],
    ['0', '00:00'],
    ['23:59', '23:59'],
  ])('reads %j typed 24-hour as %s', (t, want) =>
    assert.equal(localInput(dayAt('2026-11-29', t)), `2026-11-29T${want}`),
  );

  it.each(['24:00', '18:60', '183', '6pm', '18:3', '', '1:2:3'])('is NaN for the time %j', (t) =>
    assert.ok(Number.isNaN(dayAt('2026-11-29', t))),
  );

  it.each(['', '11/29/2026', '2026-11-29T09:00'])('is NaN for the day %j', (d) =>
    assert.ok(Number.isNaN(dayAt(d, '09:00'))),
  );
});

describe('dueLabel', () => {
  it.each([
    ['2026-11-27T18:30:00', 'today 18:30', false],
    ['2026-11-28T09:00:00', 'tomorrow 09:00', false],
    ['2026-11-26T09:05:00', 'yesterday 09:05', true],
    ['2026-12-03T09:00:00', '12/3 09:00', false],
    ['2026-11-27T12:00:00', 'today 12:00', true],
  ])('names the day of %s as %s, past %s', (due, text, past) =>
    assert.deepEqual(dueLabel(at(due), NOW), { text, past }),
  );
});

describe('todoDue', () => {
  // at night, today and tomorrow read either way
  it.each([
    ['2026-11-30T09:00:00', '2026-11-29T01:30:00', 'Mon 11/30 09:00', false],
    ['2026-11-29T09:00:00', '2026-11-29T01:30:00', 'Sun 11/29 09:00', false],
    ['2026-11-29T00:30:00', '2026-11-29T01:30:00', 'today 00:30', true],
    ['2026-11-28T18:00:00', '2026-11-29T01:30:00', 'yesterday 18:00', true],
    ['2026-11-30T09:00:00', '2026-11-29T05:00:00', 'tomorrow 09:00', false],
    ['2026-11-27T18:30:00', '2026-11-27T12:00:00', 'today 18:30', false],
  ])('writes %s out at %s while it is ahead at night, as %s', (due, now, text, past) =>
    assert.deepEqual(todoDue(at(due), at(now)), { text, past }),
  );
});

describe('an item acted on', () => {
  const snooze: TodoAction = { kind: 'snooze', due: at('2026-11-29T09:00:00') };

  it('waits 5 s for an Undo', () => assert.equal(UNDO_WINDOW, 5_000));

  it.each([
    [{ kind: 'done' }, 'Done'],
    [{ kind: 'dismiss' }, 'Dismissed'],
    [snooze, 'Snoozed until Sun 11/29 09:00'],
  ] as [TodoAction, string][])('says %j on its row as %s', (a, want) => assert.equal(actionLabel(a), want));

  it.each([
    ['personal', 'a1b2c3', { kind: 'done' }, { method: 'DELETE', path: '/api/orchestrators/personal/todos/a1b2c3' }],
    [
      'personal',
      'a1b2c3',
      { kind: 'dismiss' },
      { method: 'DELETE', path: '/api/orchestrators/personal/todos/a1b2c3?dismiss=1' },
    ],
    [
      'my desk',
      'a/b',
      snooze,
      { method: 'PATCH', path: '/api/orchestrators/my%20desk/todos/a%2Fb', body: { due: snooze.due } },
    ],
  ] as [string, string, TodoAction, unknown][])('sends for Desk %s item %s %j', (desk, id, a, want) =>
    assert.deepEqual(todoRequest(desk, id, a), want),
  );
});

describe('addedTodos', () => {
  const desk = (name: string, ...ids: string[]) => ({ name, todos: ids.map((id) => item(id)) }) as OrchestratorView;
  const state = (...orchestrators: OrchestratorView[]) => ({ orchestrators }) as AppState;
  const before = state(desk('personal', 'a'), desk('work'));

  it.each([
    ['an item new on a Desk', ['work'], state(desk('personal', 'a'), desk('work', 'b'))],
    ['one new among the old', ['personal'], state(desk('personal', 'a', 'c'), desk('work'))],
    ['the same items', [], state(desk('personal', 'a'), desk('work'))],
    ['one gone (done, dismissed)', [], state(desk('personal'), desk('work'))],
    [
      'a Desk new to it, which brings its list along',
      [],
      state(desk('personal', 'a'), desk('work'), desk('side', 'd')),
    ],
    ['an item moved to another Desk', ['work'], state(desk('personal'), desk('work', 'a'))],
    [
      'one reworded (added again, as its createdAt says)',
      ['personal'],
      state({ name: 'personal', todos: [item('a', NOW - 1, NOW)] } as OrchestratorView, desk('work')),
    ],
    [
      'none for one reworded as it came due (new as of its due): its reminder tells of it',
      [],
      state({ name: 'personal', todos: [item('a', NOW, NOW)] } as OrchestratorView, desk('work')),
    ],
    ['new ones on two Desks', ['personal', 'work'], state(desk('personal', 'a', 'b', 'c'), desk('work', 'd'))],
  ] as [string, string[], AppState][])('names the Desks of %s: %j', (_, want, next) =>
    assert.deepEqual(addedTodos(before, next), want),
  );

  it('names none over no State before, nor for a State without its lists', () => {
    assert.deepEqual(addedTodos(null, before), []);
    assert.deepEqual(addedTodos({} as AppState, before), []);
    assert.deepEqual(addedTodos(before, { orchestrators: [{ name: 'personal' }] } as AppState), []);
  });
});
