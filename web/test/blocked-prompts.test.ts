// @vitest-environment happy-dom
// blocked-prompts.ts's pure parts: the prompt a blocked agent's row offers from its screen, and which of its options go on
// the row, which in its menu. The reads and the answers are dashboard.test.tsx's (the row).
import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { rowOptions, rowPrompt } from '../src/blocked-prompts.ts';
import { promptIdentity, type PromptOption } from '../src/prompt.ts';

const opts = (...labels: string[]): PromptOption[] => labels.map((label, i) => ({ send: String(i + 1), label, description: '' }));
const labels = ([row, menu]: [PromptOption[], PromptOption[]]): [string[], string[]] => [row.map((o) => o.label), menu.map((o) => o.label)];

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
});

describe('rowOptions', () => {
  it('the first two on the row, the rest in the menu', () => {
    assert.deepEqual(labels(rowOptions(opts('apple', 'banana', 'cherry', 'damson'))), [['apple', 'banana'], ['cherry', 'damson']]);
    assert.deepEqual(labels(rowOptions(opts('Yes', 'No'))), [['Yes', 'No'], []]);
  });

  it("a permission's: what allows for good only in the menu", () => {
    assert.deepEqual(labels(rowOptions(opts('Yes', "Yes, and don't ask again for pnpm commands in /home/u/src/app", 'No, and tell Claude what to do differently (esc)'))),
      [['Yes', 'No, and tell Claude what to do differently (esc)'], ["Yes, and don't ask again for pnpm commands in /home/u/src/app"]]);
    assert.deepEqual(labels(rowOptions(opts('Yes', 'Yes, allow all edits during this session (shift+tab)', 'No'))),
      [['Yes', 'No'], ['Yes, allow all edits during this session (shift+tab)']]);
  });

  it('none that asks for typing, of a multi-select, or past 9', () => {
    assert.deepEqual(labels(rowOptions(opts('apple', 'Type something.', 'Chat about this'))), [['apple'], []]);
    assert.deepEqual(labels(rowOptions(opts('[ ] CI', '[ ] Screenshots', '[ ] Type something'))), [[], []]);
    const ten = opts(...'abcdefghij'.split(''));
    assert.deepEqual(labels(rowOptions(ten))[1].at(-1), 'i', 'the tenth would submit on its first digit');
  });
});
