/** Each Desk's to-do list. personal's has every kind of item: a PR's (its worker, its topic, its note), one due now, one due later. */
import type { TodoItem } from '../../web/src/types.ts';
import { at, T0 } from './time.ts';

const todo = (
  id: string,
  text: string,
  rest: { agent?: string; url?: string; due?: number; note?: string; topic?: string; createdAt?: number } = {},
): TodoItem => ({
  id,
  text,
  agent: rest.agent ?? null,
  url: rest.url ?? null,
  due: rest.due ?? null,
  createdAt: rest.createdAt ?? T0 - 3_600_000,
  note: rest.note ?? null,
  topic: rest.topic ?? null,
  source: null,
});

export const todos: Record<string, TodoItem[]> = {
  personal: [
    todo(
      'a1b2c3',
      'Merge PR #119 (the to-do list, bridge side) once its CI is green and the screens look right on the phone',
      {
        agent: 'review',
        url: 'https://github.com/o/herdr-yoicks/pull/119',
        topic: 'todo-list',
        note: 'The next release waits on it. The review found nothing to fix; only the phone screens are left to look at.',
      },
    ),
    todo('d4e5f6', 'Rotate the ntfy token on the PC', { due: at(0, 8), createdAt: at(-1, 18, 30) }),
    todo('0a0b0c', 'Delete ~/backup.tgz', { due: at(1, 9) }),
  ],
  work: [todo('1a2b3c', 'Approve the deploy of #123 at the PC')],
  side: [todo('4d5e6f', "Run /login in side's pane")],
};
