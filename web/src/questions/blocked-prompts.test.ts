// @vitest-environment happy-dom
// blocked-prompts.ts's pure part: the prompt a blocked agent's screen shows, for its row and its card. The reads are
// desk/AgentRow.test.tsx's (the row) and QuestionCard.test.tsx's.

import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { isQuestion, rowPrompt } from './blocked-prompts.ts';
import { promptIdentity } from './prompt.ts';

const HINT = 'Enter to select · ↑/↓ to navigate · Esc to cancel';

describe('rowPrompt', () => {
  it("reads a menu's question and options, with the screen's prompt identity", () => {
    const screen = [
      '\u001b[1m●\u001b[0m Bash(npm test)',
      '─'.repeat(40),
      ' ☐ Tests',
      '',
      'Run the Go tests now as well?',
      '',
      '\u001b[36m❯ 1. Yes\u001b[0m',
      '  2. No',
      HINT,
    ].join('\n');
    const p = rowPrompt(screen)!;
    assert.equal(p.question, 'Run the Go tests now as well?');
    assert.deepEqual(
      p.options.map((o) => o.label),
      ['Yes', 'No'],
    );
    assert.equal(p.id, promptIdentity(screen.replace(/\u001b\[[0-9;]*m/g, '')));
  });

  // bare buttons would say nothing of what they answer
  for (const [what, screen] of [
    ['a menu without a question', 'some output\n❯ 1. Yes\n  2. No'],
    ['no menu', '$ npm test\n27 passed'],
    ['an empty screen', ''],
  ]) {
    it(`reads nothing from ${what}`, () => assert.equal(rowPrompt(screen), null));
  }
});

describe('isQuestion', () => {
  const menu = (...rest: string[]) =>
    rowPrompt(['─'.repeat(40), ' ☐ Fruit', 'Pick a fruit', '', '❯ 1. apple', '  2. banana', ...rest, HINT].join('\n'))!;
  it("takes an AskUserQuestion's tab (its Chat about this) for a question", () => {
    assert.equal(isQuestion(menu('  3. Type something.', '─'.repeat(40), '  4. Chat about this')), true);
  });
  it('takes any other menu for a permission', () => assert.equal(isQuestion(menu()), false));
});
