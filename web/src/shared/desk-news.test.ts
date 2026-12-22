import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import type { AskQuestion } from '../transcript.ts';
import type { AppState, HeadlessView, OrchestratorView } from '../types.ts';
import { askedQuestions, endedTurns } from './desk-news.ts';

const ask = (question: string): AskQuestion[] => [
  { question, header: 'Pick', multiSelect: false, options: [{ label: 'a', description: '' }] },
];
const desk = (name: string, h: Partial<HeadlessView>) =>
  ({ name, headless: { completionSeq: 3, pending: null, deferred: [], ...h } }) as OrchestratorView;
const state = (...orchestrators: OrchestratorView[]) => ({ orchestrators }) as AppState;

describe('askedQuestions', () => {
  const before = state(
    desk('personal', {}),
    desk('work', {
      pending: { id: 'q1', questions: ask('Which?') },
      deferred: [{ id: 'q0', questions: ask('Later?') }],
    }),
  );

  it.each([
    [
      'a question on a Desk with none',
      ['personal'],
      state(desk('personal', { pending: { id: 'q2', questions: ask('Now?') } }), before.orchestrators[1]),
    ],
    [
      'another after the one open',
      ['work'],
      state(desk('personal', {}), desk('work', { pending: { id: 'q3', questions: ask('Then?') } })),
    ],
    ['the same one, still open', [], before],
    ['the one open answered', [], state(desk('personal', {}), desk('work', {}))],
    [
      'the one open put off',
      [],
      state(desk('personal', {}), desk('work', { deferred: [{ id: 'q1', questions: ask('Which?') }] })),
    ],
    [
      'one put off, open again (its id)',
      [],
      state(desk('personal', {}), desk('work', { pending: { id: 'q0', questions: ask('Later?') } })),
    ],
    [
      'one put off, asked again (a new id, the same questions)',
      [],
      state(desk('personal', {}), desk('work', { pending: { id: 'q4', questions: ask('Later?') } })),
    ],
    [
      'one on a Desk new to it',
      [],
      state(...before.orchestrators, desk('side', { pending: { id: 'q5', questions: ask('New?') } })),
    ],
  ] as [string, string[], AppState][])('names the Desks of %s: %j', (_, want, next) =>
    assert.deepEqual(askedQuestions(before, next), want),
  );

  it("names none over no State before, nor for one without its Desks' state", () => {
    assert.deepEqual(askedQuestions(null, before), []);
    assert.deepEqual(askedQuestions({} as AppState, before), []);
    assert.deepEqual(askedQuestions(state({ name: 'personal' } as OrchestratorView), before), []);
  });
});

describe('endedTurns', () => {
  const before = state(desk('personal', {}), desk('work', { completionSeq: 9 }));

  it.each([
    ['a turn ended', ['personal'], state(desk('personal', { completionSeq: 4 }), desk('work', { completionSeq: 9 }))],
    [
      'two ended between two States: one reply',
      ['work'],
      state(desk('personal', {}), desk('work', { completionSeq: 11 })),
    ],
    ['none ended', [], before],
    [
      'a count gone back (a saved session lost)',
      [],
      state(desk('personal', { completionSeq: 0 }), desk('work', { completionSeq: 9 })),
    ],
    ['a Desk new to it', [], state(...before.orchestrators, desk('side', { completionSeq: 5 }))],
  ] as [string, string[], AppState][])('names the Desks of %s: %j', (_, want, next) =>
    assert.deepEqual(endedTurns(before, next), want),
  );

  it("names none over no State before, nor for one without its Desks' state", () => {
    assert.deepEqual(endedTurns(null, before), []);
    assert.deepEqual(endedTurns(state({ name: 'personal' } as OrchestratorView), before), []);
  });
});
