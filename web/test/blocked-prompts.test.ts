// @vitest-environment happy-dom
// blocked-prompts.ts's pure part: the prompt a blocked agent's screen shows, for its row and its card. The reads are
// dashboard.test.tsx's (the row) and question-card.test.tsx's.
import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { isQuestion, rowPrompt } from '../src/blocked-prompts.ts';
import { promptIdentity } from '../src/prompt.ts';

describe('rowPrompt', () => {
  it("a menu with its question: the question, the options and the screen's prompt identity (the answer's expect_prompt)", () => {
    const screen = ['\u001b[1m●\u001b[0m Bash(npm test)', '─'.repeat(40), ' ☐ Tests', '', 'Run the Go tests now as well?', '',
      '\u001b[36m❯ 1. Yes\u001b[0m', '  2. No', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
    const p = rowPrompt(screen)!;
    assert.equal(p.question, 'Run the Go tests now as well?');
    assert.deepEqual(p.options.map((o) => o.label), ['Yes', 'No']);
    assert.equal(p.id, promptIdentity(screen.replace(/\u001b\[[0-9;]*m/g, '')));
  });

  it('nothing without a question (bare buttons say nothing of what they answer) or without a menu', () => {
    assert.equal(rowPrompt('some output\n❯ 1. Yes\n  2. No'), null);
    assert.equal(rowPrompt('$ npm test\n27 passed'), null);
    assert.equal(rowPrompt(''), null);
  });

  it("an AskUserQuestion's tab (its Chat about this) is a question, else a permission", () => {
    const menu = (...rest: string[]) => rowPrompt(['─'.repeat(40), ' ☐ Fruit', 'Pick a fruit', '', '❯ 1. apple', '  2. banana', ...rest, 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n'))!;
    assert.equal(isQuestion(menu('  3. Type something.', '─'.repeat(40), '  4. Chat about this')), true);
    assert.equal(isQuestion(menu()), false);
  });
});
